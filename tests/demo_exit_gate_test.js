#!/usr/bin/env node
// Negative control for the demo release gate: a demo run that records a FINDING (a regression in
// the system under test) must exit nonzero, unless DEMO_ALLOW_FINDINGS=1 marks it as an explicit
// historical/diagnostic run. A FAIL always exits nonzero. Runs a real child process per case,
// using the same recorder and exit mapping as run_demo_b.js / run_demo_c.js.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const LIB = path.resolve(__dirname, '../demo/scripts/lib.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p12-gate-'));
const child = (steps) => `const { recorder } = require(${JSON.stringify(LIB)});
const rec = recorder('gate test');
for (const [id, pass, finding] of ${JSON.stringify(steps)}) rec.step(id, 'case ' + id, pass, {}, finding ? { finding: 'synthetic regression' } : {});
const ok = rec.write(${JSON.stringify(tmp)}, 'gate', 'synthetic', { started_at: 'x', finished_at: 'x', n8n: 'none' });
process.exit(ok ? 0 : 1);`;
const cases = [
  ['all PASS exits 0', [['S-1', true], ['S-2', true]], {}, 0],
  ['one FINDING exits nonzero by default', [['S-1', true], ['S-2', false, true]], {}, 1],
  ['one FINDING exits 0 only with DEMO_ALLOW_FINDINGS=1', [['S-1', true], ['S-2', false, true]], { DEMO_ALLOW_FINDINGS: '1' }, 0],
  ['DEMO_ALLOW_FINDINGS=true (not exactly 1) does not relax the gate', [['S-2', false, true]], { DEMO_ALLOW_FINDINGS: 'true' }, 1],
  ['one FAIL exits nonzero', [['S-1', false]], {}, 1],
  ['one FAIL exits nonzero even with DEMO_ALLOW_FINDINGS=1', [['S-1', false]], { DEMO_ALLOW_FINDINGS: '1' }, 1],
];
let passed = 0, failed = 0;
for (const [name, steps, extra, want] of cases) {
  const env = { ...process.env, ...extra }; if (!('DEMO_ALLOW_FINDINGS' in extra)) delete env.DEMO_ALLOW_FINDINGS;
  const r = spawnSync(process.execPath, ['-e', child(steps)], { env, encoding: 'utf8' });
  const ok = (r.status === 0 ? 0 : 1) === want;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} (exit ${r.status})`); ok ? passed++ : failed++;
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
