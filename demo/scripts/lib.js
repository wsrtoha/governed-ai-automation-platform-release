// Shared helpers for the demo scenario scripts. Node 20+, no dependencies.
'use strict';
const fs = require('fs');
const path = require('path');

function parseArgs() {
  return Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? a.concat([[v.slice(2), arr[i + 1]]]) : a), []));
}
function context() {
  const args = parseArgs();
  const STATE = path.resolve(args.state || './demo-run/state');
  const RUN = path.dirname(STATE);
  return { args, STATE, RUN, RESULTS: path.resolve(args.results || './results'), N8N: (args.n8n || 'http://127.0.0.1:5678').replace(/\/$/, ''), IDS: JSON.parse(fs.readFileSync(path.join(RUN, 'ids.json'), 'utf8')) };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeoutMs = 20000, stepMs = 250) {
  const end = Date.now() + timeoutMs; let v;
  while (Date.now() < end) { v = await fn(); if (v) return v; await sleep(stepMs); }
  return v;
}
function jsonl(STATE, name) {
  const f = path.join(STATE, name);
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
}
function sheets(STATE) {
  const load = () => { // the mock writes atomically; retry anyway in case of a partial read
    for (let i = 0; ; i++) { try { return JSON.parse(fs.readFileSync(path.join(STATE, 'workbooks.json'), 'utf8'))['demo-p12-workbook']; } catch (e) { if (i > 20) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); } }
  };
  const tab = (title) => { const s = load().sheets.find((x) => x.title === title); const [h, ...rows] = s.values; return rows.map((r) => Object.fromEntries(h.map((k, i) => [k, r[i] === undefined ? '' : r[i]]))); };
  return { tab, config: () => Object.fromEntries(tab('_Config').map((r) => [r.key, r.value])) };
}
async function post(url, body, headers = {}) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  let text = ''; try { text = await r.text(); } catch (e) { /* ignore */ }
  return { status: r.status, text };
}
function gateOk({ failed, findings }, env = process.env) {
  return failed === 0 && (findings === 0 || env.DEMO_ALLOW_FINDINGS === '1');
}
function recorder(name) {
  const steps = [];
  return {
    steps,
    // finding: a step whose expectation describes the CORRECT behaviour of production logic; if
    // the logic does not meet it, the step is recorded as FINDING (a defect in the system under
    // test, reported for a production fix) instead of FAIL (a broken demonstration).
    step(id, title, pass, observed, opts = {}) {
      const result = pass ? 'PASS' : (opts.finding ? 'FINDING' : 'FAIL');
      steps.push({ id, title, result, pass: !!pass, observed, ...(result === 'FINDING' ? { finding: opts.finding } : {}) });
      console.log(`${result} ${id} ${title}\n     ${JSON.stringify(observed)}${result === 'FINDING' ? '\n     FINDING: ' + opts.finding : ''}`);
    },
    write(RESULTS, file, intro, meta) {
      const passed = steps.filter((x) => x.result === 'PASS').length;
      const findings = steps.filter((x) => x.result === 'FINDING');
      const failed = steps.filter((x) => x.result === 'FAIL').length;
      const summary = { demo: name, ...meta, passed, findings: findings.length, failed, total: steps.length, steps };
      fs.mkdirSync(RESULTS, { recursive: true });
      fs.writeFileSync(path.join(RESULTS, `${file}.json`), JSON.stringify(summary, null, 2));
      const md = [`# ${name}: results`, '', `Run ${meta.started_at} – ${meta.finished_at}, n8n ${meta.n8n}. **${passed}/${steps.length} expectations met, ${findings.length} finding(s), ${failed} failure(s).**`, '', intro, '',
        '| ID | Expectation | Result | Observed |', '|---|---|---|---|', ...steps.map((x) => `| ${x.id} | ${x.title} | ${x.result} | \`${JSON.stringify(x.observed).replace(/\|/g, '/')}\` |`),
        ...(findings.length ? ['', '## Findings (defects in the system under test)', '', ...findings.map((x) => `- **${x.id}:** ${x.finding}`)] : [])].join('\n');
      fs.writeFileSync(path.join(RESULTS, `${file}.md`), md + '\n');
      console.log(`\n${passed}/${steps.length} expectations met, ${findings.length} finding(s), ${failed} failure(s); results in ${RESULTS}`);
      // Release gate: any FINDING (a regression in the system under test) makes the run fail.
      // DEMO_ALLOW_FINDINGS=1 is for an explicit historical/diagnostic run only.
      return gateOk({ failed, findings: findings.length });
    },
  };
}
module.exports = { context, sleep, waitFor, jsonl, sheets, post, recorder, gateOk };
