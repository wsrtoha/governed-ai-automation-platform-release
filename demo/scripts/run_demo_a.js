#!/usr/bin/env node
// Demonstration A – audit integrity, run against REAL n8n executions of the production
// Audit Sink, Audit Chain Re-Chainer and Audit Chain Verify (demo copies made by prepare_demo.js).
// External services are mocked (mock/mock_server.js); the workbook state is a local JSON file.
//
// Requires: a running isolated n8n with the demo workflows imported and the Audit Sink published,
// the mock running with --state <state dir>, and the n8n CLI available for `n8n execute`.
// Usage: node run_demo_a.js --state <dir> --results <dir> [--n8n http://127.0.0.1:5678] [--cli "npx n8n"]
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { gateOk } = require('./lib');

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? a.concat([[v.slice(2), arr[i + 1]]]) : a), []));
const STATE = path.resolve(args.state || './demo-run/state');
const RESULTS = path.resolve(args.results || './results');
const N8N = (args.n8n || 'http://127.0.0.1:5678').replace(/\/$/, '');
const CLI = (args.cli || 'npx n8n').split(' ');
const SINK = `${N8N}/webhook/demo-audit-sink`;
const KEY = { 'X-Audit-Key': 'demo-only-key' };
const WB = 'demo-p12-workbook';
const IDS_ALL = JSON.parse(fs.readFileSync(path.join(path.dirname(STATE), 'ids.json'), 'utf8')); // written by prepare_demo.js
const IDS = { verify: IDS_ALL.verify, rechain: IDS_ALL.rechainer };
const FIELDS = ['timestamp', 'execution_id', 'workflow_name', 'event_type', 'severity', 'entity_id', 'entity_type', 'actor', 'result', 'duration_ms', 'error_code', 'error_message', 'metadata', 'trace_id', 'payload_hash', 'approval_level', 'approval_evidence'];
const GENESIS = 'genesis_v1_2026-05-04';

const wbFile = path.join(STATE, 'workbooks.json');
const readWb = () => { for (let i = 0; ; i++) { try { return JSON.parse(fs.readFileSync(wbFile, 'utf8')); } catch (e) { if (i > 20) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); } } };
const writeWb = (wb) => fs.writeFileSync(wbFile, JSON.stringify(wb, null, 2));
const sheet = (wb, title) => wb[WB].sheets.find((s) => s.title === title);
const auditRows = () => sheet(readWb(), 'Audit Log').values.slice(1);
const dlqRows = () => sheet(readWb(), '_DLQ').values.slice(1);
const config = () => Object.fromEntries(sheet(readWb(), '_Config').values.slice(1).map((r) => [r[0], r[1]]));
const telegram = () => (fs.existsSync(path.join(STATE, 'telegram.jsonl')) ? fs.readFileSync(path.join(STATE, 'telegram.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function post(body, headers = KEY) {
  const before = fs.statSync(wbFile).mtimeMs;
  const r = await fetch(SINK, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  // The sink answers after its writes; still wait until the mock has saved them (cold starts are slow).
  for (let i = 0; i < 40 && r.status !== 403 && fs.statSync(wbFile).mtimeMs === before; i++) await sleep(250);
  await sleep(300);
  return r.status;
}
function execute(id) {
  const r = spawnSync(CLI[0], CLI.slice(1).concat(['execute', `--id=${id}`]), { encoding: 'utf8', env: { ...process.env, N8N_RUNNERS_BROKER_PORT: process.env.DEMO_CLI_BROKER_PORT || '5690' }, timeout: 240000 });
  const out = (r.stdout || '') + (r.stderr || '');
  const pick = (re) => { const m = re.exec(out); return m ? m[1] : null; };
  return { code: r.status, result: pick(/"verification_result":\s*"([A-Z_]+)"/), verified: pick(/"chain_rows_count":\s*(\d+)/), firstBroken: pick(/"first_broken_row":\s*(\d+)/), updates: pick(/"updates":\s*(\d+)/), halt: pick(/"_halt":\s*(true|false)/), raw: out };
}
function rechainAll(rows, mutate) { // the attacker: rewrite every row and recompute every hash from genesis
  let prev = GENESIS;
  return rows.map((row, i) => {
    const r = row.slice(); if (mutate) mutate(r, i);
    const data = FIELDS.map((f, j) => `${f}=${r[j] || ''}`).join('|');
    r[17] = crypto.createHash('sha256').update(prev + data).digest('hex').slice(0, 16); prev = r[17]; return r;
  });
}

const steps = [];
// finding: the expectation is the CORRECT behaviour of production logic; if not met the step is a
// FINDING (defect in the system under test), not a FAIL (broken demonstration). Both fail the run.
function step(id, title, pass, observed, opts = {}) {
  const result = pass ? 'PASS' : (opts.finding ? 'FINDING' : 'FAIL');
  steps.push({ id, title, result, pass: !!pass, observed, ...(result === 'FINDING' ? { finding: opts.finding } : {}) });
  console.log(`${result} ${id} ${title}\n     ${JSON.stringify(observed)}${result === 'FINDING' ? '\n     FINDING: ' + opts.finding : ''}`);
}

(async () => {
  // Readiness: published webhooks register a little after /healthz answers. A probe without the
  // auth header returns 403 once the webhook exists (404 before) and writes nothing.
  for (let i = 0; i < 60; i++) {
    const p = await fetch(SINK, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => ({ status: 0 }));
    if (p.status === 403) break; await sleep(1000);
  }
  const startedAt = new Date().toISOString();
  const pristine = readWb();
  const n0 = auditRows().length, d0 = dlqRows().length, t0 = telegram().length;

  // --- Audit Sink (webhook, header auth, validation, DLQ) ---
  let s = await post({ workflow_name: 'Demo Caller', event_type: 'demo.task_created', severity: 'INFO', entity_id: 'demo-a1' });
  step('A-1', 'Valid event -> 204, one row appended (unhashed until re-chaining)', s === 204 && auditRows().length === n0 + 1 && !auditRows().at(-1)[17], { http: s, audit_rows: auditRows().length, chain_hash: auditRows().at(-1)[17] || '' });

  let n = auditRows().length;
  s = await post({ workflow_name: 'Demo Caller', event_type: 'demo.no_auth', severity: 'INFO' }, {});
  step('A-2', 'Missing auth header -> rejected, nothing written', s >= 400 && s < 500 && auditRows().length === n, { http: s, audit_rows: auditRows().length });

  s = await post({ events: [{ event_type: 'x' }, { workflow_name: 'Demo', severity: 'loud' }] });
  step('A-3', 'All-invalid batch -> 400, rejected events go to the dead-letter sheet, audit log untouched', s === 400 && auditRows().length === n && dlqRows().length > d0, { http: s, audit_rows: auditRows().length, dlq_rows: dlqRows().length });

  let d = dlqRows().length;
  // distinct timestamps on purpose: identical timestamps are exercised separately in A-13
  const tb = Date.now();
  s = await post({ events: [{ workflow_name: 'Demo Caller', event_type: 'demo.batch_1', severity: 'INFO', timestamp: new Date(tb).toISOString() }, { workflow_name: 'Demo Caller', event_type: 'demo.batch_2', severity: 'WARN', timestamp: new Date(tb + 7).toISOString() }, { severity: 'INFO' }] });
  step('A-4', 'Mixed batch (2 valid, 1 invalid) -> 204, 2 rows appended, 1 dead-lettered', s === 204 && auditRows().length === n + 2 && dlqRows().length === d + 1, { http: s, audit_rows: auditRows().length, dlq_rows: dlqRows().length });

  n = auditRows().length;
  const dup = { workflow_name: 'Demo Caller', event_type: 'demo.duplicate', severity: 'INFO', entity_id: 'same-entity' };
  await post(dup); await post(dup);
  step('A-5', 'Same event sent twice -> two rows (the sink does not deduplicate; idempotency belongs to callers)', auditRows().length === n + 2, { audit_rows: auditRows().length });

  // --- Verify before and after re-chaining ---
  let v = execute(IDS.verify);
  const hashedBefore = auditRows().filter((r) => r[17]).length;
  step('A-6', 'Verify with an unhashed tail -> PASS over the hashed rows only; the tail is not yet covered', v.result === 'PASS' && Number(v.verified) === hashedBefore && /^PASS at /.test(config().chain_verification_status || ''), { result: v.result, rows_verified: v.verified, hashed_rows: hashedBefore, total_rows: auditRows().length, config_status: config().chain_verification_status });

  const rc = execute(IDS.rechain);
  const hashedAfter = auditRows().filter((r) => r[17]).length;
  step('A-7', 'Re-Chainer extends the chain over the tail (lock acquired and released)', rc.code === 0 && hashedAfter > hashedBefore && !(config().rechainer_lock || ''), { updates: rc.updates, halt: rc.halt, hashed_rows: hashedAfter, total_rows: auditRows().length, lock_after: config().rechainer_lock || '', status: config().rechainer_status });

  v = execute(IDS.verify);
  step('A-8', 'Verify after re-chaining -> PASS covering every hashed row', v.result === 'PASS' && Number(v.verified) === auditRows().filter((r) => r[17]).length, { result: v.result, rows_verified: v.verified, hashed_rows: auditRows().filter((r) => r[17]).length });
  const afterRechain = readWb();

  // --- Tampering ---
  let wb = readWb(); sheet(wb, 'Audit Log').values[3][8] = 'tampered'; writeWb(wb);
  const tg = telegram().length;
  v = execute(IDS.verify);
  step('A-9', 'One field edited in data row 3 -> FAIL at that row, Telegram alert, FAIL recorded in config', v.result === 'FAIL' && Number(v.firstBroken) === 4 && telegram().length === tg + 1 && /^FAIL at /.test(config().chain_verification_status || ''), { result: v.result, first_broken_sheet_row: v.firstBroken, telegram_alerts: telegram().length - tg, config_status: config().chain_verification_status });

  // --- Limitation: full-chain rewrite without an external anchor ---
  writeWb(afterRechain);
  wb = readWb(); const log = sheet(wb, 'Audit Log');
  const anchorHashFromBefore = log.values[5][17]; // what an external notary would have recorded earlier
  log.values = [log.values[0]].concat(rechainAll(log.values.slice(1), (r, i) => { if (i === 2) r[8] = 'rewritten'; }));
  writeWb(wb);
  v = execute(IDS.verify);
  step('A-10', 'LIMITATION: whole chain rewritten from genesis by someone with write access -> PASS (not detected)', v.result === 'PASS', { result: v.result, note: 'expected: the chain alone cannot detect a consistent full rewrite' });

  wb = readWb(); const cfg = sheet(wb, '_Config');
  cfg.values.push(['anchor_row', '6', 'demo: recorded externally before the rewrite'], ['anchor_chain_hash', anchorHashFromBefore, 'demo: recorded externally before the rewrite']);
  writeWb(wb);
  v = execute(IDS.verify);
  step('A-11', 'Same rewrite with an externally recorded anchor hash -> FAIL_ANCHOR_NOT_FOUND (rewrite detected)', v.result === 'FAIL_ANCHOR_NOT_FOUND', { result: v.result, anchor_hash_prefix: anchorHashFromBefore.slice(0, 6) });

  // --- Kill switch ---
  writeWb(afterRechain);
  wb = readWb(); sheet(wb, '_Config').values.find((r) => r[0] === 'MASTER_SWITCH')[1] = 'OFF'; writeWb(wb);
  const before = JSON.stringify(sheet(readWb(), '_Config').values.find((r) => r[0] === 'chain_verification_status'));
  v = execute(IDS.verify);
  const haltedRow = auditRows().at(-1);
  step('A-12', 'Master switch OFF -> Verify halts at its first gate, emits a halt event, writes no verification status', v.result === null && JSON.stringify(sheet(readWb(), '_Config').values.find((r) => r[0] === 'chain_verification_status')) === before && haltedRow[3] === 'workflow.halted_by_master_switch', { verification_result: v.result, last_event: haltedRow[3] });

  // --- Two events with the same timestamp (one batch stamped in the same millisecond) ---
  writeWb(pristine);
  const sameTs = new Date().toISOString();
  s = await post({ events: [{ workflow_name: 'Demo Caller', event_type: 'demo.same_ms_1', severity: 'INFO', timestamp: sameTs }, { workflow_name: 'Demo Caller', event_type: 'demo.same_ms_2', severity: 'INFO', timestamp: sameTs }] });
  const rc13 = execute(IDS.rechain);
  const twins = () => auditRows().filter((r) => r[0] === sameTs);
  v = execute(IDS.verify);
  step('A-13', 'Two rows with the same timestamp but different event types -> Re-Chainer hashes each row in place; Verify PASS', s === 204 && twins().length === 2 && twins().every((r) => r[17]) && v.result === 'PASS',
    { http: s, rows_with_that_timestamp: twins().length, hashed: twins().filter((r) => r[17]).length, rechainer_updates: rc13.updates, verify: v.result, first_broken_row: v.firstBroken || null },
    { finding: 'The Re-Chainer\'s collision guard checks timestamp+execution_id+event_type, but its Sheets update node matches on the first matching column only (timestamp), as n8n 2.x does. The second row\'s hash is written into the first row, the second stays unhashed, and the next Verify reports a break (false tamper alarm).' });

  // --- Exact duplicate (same timestamp, execution id and event type): guard halts and must alert ---
  writeWb(pristine);
  const dupTs = new Date().toISOString(); const tg14 = telegram().length;
  s = await post({ events: [{ workflow_name: 'Demo Caller', event_type: 'demo.exact_dup', severity: 'INFO', timestamp: dupTs }, { workflow_name: 'Demo Caller', event_type: 'demo.exact_dup', severity: 'INFO', timestamp: dupTs }] });
  const rc14 = execute(IDS.rechain);
  const dups = auditRows().filter((r) => r[0] === dupTs);
  const halted = /halt=true/.test(config().rechainer_status || '');
  const alerts14 = telegram().slice(tg14).map((m) => String((m.body && m.body.text) || ''));
  step('A-14', 'Two rows that are exact duplicates -> Re-Chainer halts before them, writes no hash there, and sends the HALT alert', s === 204 && dups.length === 2 && dups.every((r) => !r[17]) && halted && alerts14.some((t) => /halt/i.test(t)),
    { http: s, duplicate_rows: dups.length, hashed: dups.filter((r) => r[17]).length, status: config().rechainer_status, telegram_alerts: alerts14.length },
    { finding: 'The Re-Chainer halt alert does not fire: Halt? reads _halt from the output of Write Status, which is the written config row, so the alert branch is never taken (A-13b).' });

  writeWb(pristine);
  const passed = steps.filter((x) => x.pass).length;
  const findings = steps.filter((x) => x.result === 'FINDING');
  const failed = steps.filter((x) => x.result === 'FAIL').length;
  const summary = { demo: 'A – audit integrity', started_at: startedAt, finished_at: new Date().toISOString(), n8n: spawnSync(CLI[0], CLI.slice(1).concat(['--version']), { encoding: 'utf8' }).stdout.trim(), passed, findings: findings.length, failed, total: steps.length, steps };
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'demo_a_results.json'), JSON.stringify(summary, null, 2));
  const md = [`# Demo A – audit integrity: results`, '', `Run ${summary.started_at} – ${summary.finished_at}, n8n ${summary.n8n}. **${passed}/${steps.length} expectations met, ${findings.length} finding(s), ${failed} failure(s).**`, '',
    'Real n8n executions of the production Audit Sink, Audit Chain Re-Chainer and Audit Chain Verify (demo copies: credentials and sheet IDs swapped, logic unchanged). Google Sheets and Telegram are local mocks.', '',
    '| ID | Expectation | Result | Observed |', '|---|---|---|---|', ...steps.map((x) => `| ${x.id} | ${x.title} | ${x.result} | \`${JSON.stringify(x.observed).replace(/\|/g, '/')}\` |`),
    ...(findings.length ? ['', '## Findings (defects in the system under test)', '', ...findings.map((x) => `- **${x.id}:** ${x.finding}`)] : [])].join('\n');
  fs.writeFileSync(path.join(RESULTS, 'demo_a_results.md'), md + '\n');
  console.log(`\n${passed}/${steps.length} expectations met, ${findings.length} finding(s), ${failed} failure(s); results in ${RESULTS}`);
  process.exit(gateOk({ failed, findings: findings.length }) ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
