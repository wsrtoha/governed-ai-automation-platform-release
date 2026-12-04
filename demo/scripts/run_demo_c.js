#!/usr/bin/env node
// Demonstration C – local reliability and the hybrid local/cloud SMS pipeline, run against REAL
// n8n executions of the production Ping Intake, Ping Monitor, Local Error Reporter, SMS Intake and
// SMS Processor (demo copies) on a throwaway PostgreSQL with a schema reconstructed from the
// workflow SQL. Ollama, OpenAI and Telegram are local mocks with canned answers
// (demo/fixtures/llm_responses.json): model QUALITY is not tested here, only the pipeline logic
// around the models (routing, merge rules, egress, retention, failure handling).
// Usage: node run_demo_c.js --state <dir> --results <dir> [--n8n …] [--cli <n8n>] [--psql psql]
'use strict';
const { spawnSync } = require('child_process');
const { context, sleep, waitFor, jsonl, post, recorder } = require('./lib');

const { args, STATE, RESULTS, N8N, IDS } = context();
const CLI = (args.cli || 'npx n8n').split(' ');
const PSQL = args.psql || process.env.PSQL || 'psql';
const rec = recorder('Demo C – local reliability and hybrid AI');
const ID_HEADER = { 'tailscale-user-login': 'user@example.com' }; // overlay identity the intakes require

function sql(q) {
  const r = spawnSync(PSQL, ['-h', '127.0.0.1', '-p', '5433', '-U', 'p12demo', '-d', 'p12demo', '-At', '-F', '\t', '-v', 'ON_ERROR_STOP=1', '-c', q], { encoding: 'utf8', env: { ...process.env, PGPASSWORD: 'demo-only' } });
  if (r.status !== 0) throw new Error(`psql: ${r.stderr}`);
  return r.stdout.trim() ? r.stdout.trim().split('\n').map((l) => l.split('\t')) : [];
}
const one = (q) => { const r = sql(q); return r.length ? r[0][0] : null; };
function execute(id) {
  const r = spawnSync(CLI[0], CLI.slice(1).concat(['execute', `--id=${id}`]), { encoding: 'utf8', env: { ...process.env, N8N_RUNNERS_BROKER_PORT: process.env.DEMO_CLI_BROKER_PORT || '5690' }, timeout: 300000 });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}
const tg = () => jsonl(STATE, 'telegram.jsonl');
const llm = () => jsonl(STATE, 'llm.jsonl');
const ping = (headers, battery = 80) => post(`${N8N}/webhook/demo-ping-intake`, { event: 'system:ping', payload: { health: { version: 'demo-1.0', checks: { 'battery:level': { observedValue: battery }, 'battery:charging': { observedValue: 0 }, 'connection:status': { observedValue: 1 }, 'connection:transport': { observedValue: 2 } } } } }, headers);
let smsSeq = 0;
const sms = (text, headers = ID_HEADER, sender = '+15550001111', receivedAt = new Date().toISOString()) => post(`${N8N}/webhook/demo-sms-intake`,
  { id: `delivery-${++smsSeq}`, event: 'sms:received', payload: { messageId: `demo-msg-${Date.now()}-${smsSeq}`, sender, message: text, receivedAt } }, { 'x-timestamp': String(Math.floor(Date.now() / 1000)), ...headers });
const setSwitch = (on) => sql(`UPDATE p12_master_switch SET enabled=${on} WHERE id=1`);

(async () => {
  const started_at = new Date().toISOString();
  await waitFor(async () => (await post(`${N8N}/webhook/demo-sms-intake`, {})).status !== 404, 60000, 1000);
  // repeatable: start from empty tables and default switches
  sql('TRUNCATE p12_ping_status, p12_error_report_state, p12_error_reports, p12_sms_inbox, p12_sms_drops RESTART IDENTITY');
  sql('UPDATE p12_master_switch SET enabled=true; UPDATE p12_nano_config SET nano_enabled=true, error_reporter_enabled=true');

  // ---------- liveness ----------
  let r = await ping(ID_HEADER, 77); await sleep(1500);
  let row = sql('SELECT battery_level, connection_ok, app_version FROM p12_ping_status WHERE id=1')[0];
  rec.step('C-1', 'Phone ping with the operator overlay identity -> status row upserted with typed fields', r.status === 200 && row && row[0] === '77' && row[1] === 't' && row[2] === 'demo-1.0', { http: r.status, row });

  r = await ping({ 'tailscale-user-login': 'intruder@example.org' }, 5); await sleep(1500);
  row = sql('SELECT battery_level FROM p12_ping_status WHERE id=1')[0];
  rec.step('C-2', 'Ping with a foreign overlay identity -> ignored, status unchanged', row[0] === '77', { http: r.status, battery_level: row[0] });

  setSwitch(false); r = await ping(ID_HEADER, 66); await sleep(1500); setSwitch(true);
  rec.step('C-3', 'Ping while the kill switch is OFF -> still recorded (telemetry bypasses the switch by design)', one('SELECT battery_level FROM p12_ping_status WHERE id=1') === '66', { http: r.status, battery_level: one('SELECT battery_level FROM p12_ping_status WHERE id=1') });

  sql("UPDATE p12_ping_status SET last_ping_at=now()-interval '40 minutes', monitor_started_at=now()-interval '2 hours', last_alert_at=NULL WHERE id=1");
  let t0 = tg().length; execute(IDS.ping_monitor);
  rec.step('C-4', 'No ping for 40 min (cadence 10) -> Ping Monitor sends a heartbeat-gap alert and records it', tg().slice(t0).some((m) => /heartbeat gap/i.test(m.text || '')) && one('SELECT last_alert_at IS NOT NULL FROM p12_ping_status WHERE id=1') === 't', { alerts: tg().slice(t0).map((m) => (m.text || '').slice(0, 40)) });

  t0 = tg().length; execute(IDS.ping_monitor);
  rec.step('C-5', 'Monitor runs again 1 min later -> no second alert (at most one per 2 h)', tg().slice(t0).length === 0, { alerts: tg().slice(t0).length });

  sql('UPDATE p12_ping_status SET last_alert_at=NULL WHERE id=1'); setSwitch(false); t0 = tg().length; execute(IDS.ping_monitor); setSwitch(true);
  rec.step('C-6', 'Same gap with the kill switch OFF -> monitor is gated, no alert', tg().slice(t0).length === 0, { alerts: tg().slice(t0).length });

  // ---------- durable-first local error reporting ----------
  t0 = tg().length;
  r = await post(`${N8N}/webhook/demo-fail`, { reason: 'first' });
  await waitFor(() => one("SELECT count(*) FROM p12_error_reports WHERE disposition='alerted'") === '1', 30000);
  rec.step('C-7', 'A workflow fails -> error stored in PostgreSQL first, then one Telegram alert; record marked alerted', one("SELECT count(*) FROM p12_error_reports WHERE disposition='alerted'") === '1' && tg().slice(t0).some((m) => /Local n8n error/i.test(m.text || '')),
    { http: r.status, reports: sql('SELECT workflow_name, node_name, disposition FROM p12_error_reports ORDER BY report_id'), alerts: tg().slice(t0).length });

  t0 = tg().length;
  await post(`${N8N}/webhook/demo-fail`, { reason: 'second' });
  await waitFor(() => one("SELECT count(*) FROM p12_error_reports WHERE disposition='suppressed'") === '1', 30000);
  rec.step('C-8', 'Same workflow fails again within 15 min -> stored, alert suppressed, suppressed counter incremented', one("SELECT count(*) FROM p12_error_reports WHERE disposition='suppressed'") === '1' && tg().slice(t0).length === 0 && one('SELECT max(suppressed_count) FROM p12_error_report_state') === '1',
    { reports: sql('SELECT disposition FROM p12_error_reports ORDER BY report_id').map((x) => x[0]), new_alerts: tg().slice(t0).length, suppressed_count: one('SELECT max(suppressed_count) FROM p12_error_report_state') });

  sql('UPDATE p12_nano_config SET error_reporter_enabled=false WHERE id=1'); const n0 = one('SELECT count(*) FROM p12_error_reports'); t0 = tg().length;
  await post(`${N8N}/webhook/demo-fail`, { reason: 'off-ramp' }); await sleep(6000);
  sql('UPDATE p12_nano_config SET error_reporter_enabled=true WHERE id=1');
  rec.step('C-9', 'Reporter switched off through its off-ramp flag -> no alert and no record (the off-ramp is a full stop)', one('SELECT count(*) FROM p12_error_reports') === n0 && tg().slice(t0).length === 0, { records_before: n0, records_after: one('SELECT count(*) FROM p12_error_reports'), alerts: tg().slice(t0).length });

  // ---------- SMS intake ----------
  r = await sms('SYNTHETIC-BILL Demo Water Utility: your bill of $84.20 is due Jan 15.'); await sleep(1500);
  rec.step('C-10', 'Valid SMS with the operator identity -> stored as pending (parameterized insert)', r.status === 200 && one("SELECT count(*) FROM p12_sms_inbox WHERE status='pending' AND body LIKE 'SYNTHETIC-BILL%'") === '1', { http: r.status, rows: sql('SELECT status, layer1_reason FROM p12_sms_inbox') });

  const before = one('SELECT count(*) FROM p12_sms_inbox');
  r = await sms('Synthetic test message', { 'tailscale-user-login': 'intruder@example.org' }); await sleep(1500);
  rec.step('C-11', 'SMS with a foreign overlay identity -> 401, nothing stored', r.status === 401 && one('SELECT count(*) FROM p12_sms_inbox') === before, { http: r.status });

  setSwitch(false); r = await sms('Synthetic message while paused'); await sleep(1500); setSwitch(true);
  rec.step('C-12', 'SMS while the kill switch is OFF -> 503 so the gateway retries later, nothing stored', r.status === 503 && one('SELECT count(*) FROM p12_sms_inbox') === before, { http: r.status });

  const OTP_SENDER = '55512';
  r = await sms('Your verification code is 482913. Do not share it.', ID_HEADER, OTP_SENDER); await sleep(1500);
  const otp = sql(`SELECT status, layer1_reason FROM p12_sms_inbox WHERE sender='${OTP_SENDER}'`);
  const drops = sql(`SELECT rule_fired, body_length FROM p12_sms_drops WHERE sender='${OTP_SENDER}'`);
  rec.step('C-13', 'One-time code -> classified by the deterministic filter (not by a model); drop telemetry keeps counts, not text', r.status === 200 && otp.length === 1 && otp[0][0] === 'otp_dropped' && drops.length >= 1,
    { http: r.status, inbox: otp, drops });

  await sms('SYNTHETIC-FRAUD Demo Bank alert: unusual card activity detected.', ID_HEADER, '+15550002222'); await sleep(1500);

  // ---------- SMS processing: local model, cloud recall audit, merge ----------
  const l0 = llm().length;
  execute(IDS.sms_processor);
  const bill = sql("SELECT status, obligation_json->>'type', obligation_json->>'_source', nano_audit_json->>'status' FROM p12_sms_inbox WHERE body LIKE 'SYNTHETIC-BILL%'")[0] || [];
  const calls = llm().slice(l0);
  rec.step('C-14', 'Bill SMS -> local model extracts the obligation; result stored; local model called with the date-anchored prompt', bill[0] === 'processed' && bill[1] === 'bill' && calls.some((c) => c.provider === 'ollama' && /SYNTHETIC-BILL/.test(c.prompt || '')),
    { row: bill, providers: calls.map((c) => c.provider) });
  const auditCall = calls.find((c) => c.provider === 'openai' && JSON.stringify(c.messages || '').includes('SYNTHETIC-BILL'));
  rec.step('C-15', 'Cloud recall audit is called with the raw SMS text and sender (the documented egress), only to the mocked endpoint', !!auditCall && JSON.stringify(auditCall.messages).includes('+15550001111'),
    { openai_calls: calls.filter((c) => c.provider === 'openai').length, includes_raw_text: !!auditCall });

  const fraud = sql("SELECT status, obligation_json->>'_source', obligation_json->>'counterparty' FROM p12_sms_inbox WHERE body LIKE 'SYNTHETIC-FRAUD%'")[0] || [];
  rec.step('C-16', 'Local model says "no obligation", cloud auditor finds one -> row promoted (nano_recall), nothing dropped', fraud[0] === 'processed' && fraud[1] === 'nano_recall', { row: fraud, note: 'model answers are canned; this checks the merge rule, not model quality' });

  // OTP audited, then its text purged
  const otpBody = one(`SELECT body IS NULL FROM p12_sms_inbox WHERE sender='${OTP_SENDER}'`);
  rec.step('C-17', 'One-time code text is erased once it has been audited', otpBody === 't', { body_erased: otpBody === 't', audited: one(`SELECT nano_audited_at IS NOT NULL FROM p12_sms_inbox WHERE sender='${OTP_SENDER}'`) });

  // nano disabled
  sql('UPDATE p12_nano_config SET nano_enabled=false WHERE id=1');
  await sms('SYNTHETIC-OTHER Demo pharmacy: your order is ready.', ID_HEADER, '+15550003333'); await sleep(1500);
  const l1 = llm().length; execute(IDS.sms_processor); sql('UPDATE p12_nano_config SET nano_enabled=true WHERE id=1');
  const after = llm().slice(l1);
  rec.step('C-18', 'Recall audit switched off -> only the local model is called; no SMS text leaves the host', after.some((c) => c.provider === 'ollama') && !after.some((c) => c.provider === 'openai') && one("SELECT status FROM p12_sms_inbox WHERE body LIKE 'SYNTHETIC-OTHER%'") === 'processed',
    { providers: after.map((c) => c.provider) });

  // retention
  sql("INSERT INTO p12_sms_inbox (message_id, sender, body, received_at, status, layer1_reason) VALUES ('old-1', '+15550009999', 'SYNTHETIC old message', now()-interval '31 days', 'processed', 'kept'), ('old-2', '+15550009998', 'SYNTHETIC unprocessed', now()-interval '31 days', 'error', 'kept'), ('noise-1', '+15550009997', 'SYNTHETIC promo', now()-interval '8 days', 'processed', 'noise:promo')");
  sql("INSERT INTO p12_sms_drops (received_at, dropped_at, sender, rule_fired, body_length) VALUES (now()-interval '31 days', now()-interval '31 days', '+15550009996', 'otp', 20)");
  execute(IDS.sms_processor);
  const ret = sql("SELECT message_id, status, body IS NULL FROM p12_sms_inbox WHERE message_id IN ('old-1','old-2','noise-1') ORDER BY message_id");
  const oldDrops = one("SELECT count(*) FROM p12_sms_drops WHERE dropped_at < now()-interval '30 days'");
  const m = Object.fromEntries(ret.map((x) => [x[0], { status: x[1], body_null: x[2] === 't' }]));
  rec.step('C-19', 'Retention: text older than 30 days erased, noise text older than 7 days erased, failed rows older than 30 days flagged expired (not deleted), drop log older than 30 days purged',
    m['old-1'] && m['old-1'].body_null && m['noise-1'] && m['noise-1'].body_null && m['old-2'] && m['old-2'].status === 'expired_unprocessed' && oldDrops === '0',
    { rows: m, old_drops: oldDrops, note: 'a PENDING row is fetched before the retention steps run, so an old pending row is still processed once in that run' });

  const ok = rec.write(RESULTS, 'demo_c_results', 'Real n8n executions of the production Ping Intake, Ping Monitor, Local Error Reporter, SMS Intake and SMS Processor (demo copies: credentials, hosts and placeholders swapped, logic unchanged) on a throwaway PostgreSQL whose schema was reconstructed from the workflow SQL. Ollama, OpenAI and Telegram are local mocks with canned answers, so model quality is NOT tested; the routing, merge, egress, retention and failure-handling logic is. A clearly labelled harness workflow fails on purpose to trigger the error workflow.',
    { started_at, finished_at: new Date().toISOString(), n8n: (spawnSync(CLI[0], CLI.slice(1).concat(['--version']), { encoding: 'utf8' }).stdout || '').trim() });
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
