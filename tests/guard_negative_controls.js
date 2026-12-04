#!/usr/bin/env node
// Negative controls for tests/validate_workflows.js: each case injects one violation into a
// temporary copy of workflows/ and expects the guard to fail with the matching check id.
// Node 20+, no dependencies, no network.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO = path.join(__dirname, '..');
const GUARD = path.join(__dirname, 'validate_workflows.js');
const SINK = 'workflows/audit-governance/P12_Audit_Sink_v1_5.sanitized.json';
const VERIFY = 'workflows/audit-governance/P12_Audit_Chain_Verify_v2_1_9.sanitized.json';
const MSC = 'workflows/human-approval/P12_Master_Switch_Control_v4_4.sanitized.json';
const PING = 'workflows/monitoring-recovery/P12_Ping_Intake_v1_0_1.sanitized.json';

const edit = (root, rel, fn) => { const f = path.join(root, rel); const d = JSON.parse(fs.readFileSync(f, 'utf8')); fn(d); fs.writeFileSync(f, JSON.stringify(d, null, 2)); };
const execNode = (d) => d.nodes.find((n) => n.type === 'n8n-nodes-base.executeWorkflow');

const CASES = [
  ['W-1', 'unexpected top-level key (versionId from a raw export)', (r) => edit(r, SINK, (d) => { d.versionId = 'x'; })],
  ['W-2', 'workflow exported active', (r) => edit(r, SINK, (d) => { d.active = true; })],
  ['W-3', 'real-looking credential id', (r) => edit(r, SINK, (d) => { const n = d.nodes.find((x) => x.credentials); n.credentials[Object.keys(n.credentials)[0]].id = 'Ab3dE6gH9jK2mN5p'; })],
  ['W-4', 'connection to a missing node', (r) => edit(r, SINK, (d) => { const k = Object.keys(d.connections)[0]; d.connections[k].main[0].push({ node: 'Ghost', type: 'main', index: 0 }); })],
  ['W-5', 'captured pinData', (r) => edit(r, SINK, (d) => { d.pinData = { Webhook: [{ json: { a: 1 } }] }; })],
  ['W-6', 'duplicate webhook path', (r) => edit(r, PING, (d) => { d.nodes.find((n) => n.type === 'n8n-nodes-base.webhook').parameters.path = 'demo-audit-sink'; })],
  ['W-6', 'non-demo webhook path', (r) => edit(r, PING, (d) => { d.nodes.find((n) => n.type === 'n8n-nodes-base.webhook').parameters.path = 'a7c3f0d2-live-path'; })],
  ['W-7', 'e-mail address outside nodes (settings)', (r) => edit(r, SINK, (d) => { d.settings.owner = 'someone@realmail.example.org'; })],
  ['W-7', 'private host URL inside a nested parameter', (r) => edit(r, VERIFY, (d) => { d.nodes.find((n) => n.type === 'n8n-nodes-base.httpRequest').parameters.url = 'https://n8n.internal.lan/webhook/x'; })],
  ['W-8', 'production-style workflow id in Execute Workflow', (r) => edit(r, MSC, (d) => { execNode(d).parameters.workflowId.value = 'Xy7Kp2Qm9Lw4Rt6Z'; })],
  ['W-8', 'excluded alias not listed in the manifest', (r) => edit(r, MSC, (d) => { execNode(d).parameters.workflowId.value = 'EXCLUDED-unlisted-helper'; })],
  ['W-8', 'error workflow pointing outside the repository', (r) => edit(r, SINK, (d) => { d.settings.errorWorkflow = 'Zq81mPw3Lk5Nr7Tb'; })],
  ['W-8', 'stale manifest entry', (r) => { const f = path.join(r, 'workflows/references.json'); const m = JSON.parse(fs.readFileSync(f, 'utf8')); m.references.push({ source_file: SINK, node: 'Nope', target: 'EXCLUDED-nope' }); fs.writeFileSync(f, JSON.stringify(m)); }],
  ['W-9', 'non-regenerated node UUID', (r) => edit(r, SINK, (d) => { d.nodes[0].id = '3f2b9c1e-7a4d-4e8b-9c0f-1d2e3f4a5b6c'; })],
  ['W-11', 'sanitizer placeholder pasted into JavaScript', (r) => edit(r, MSC, (d) => { const n = d.nodes.find((x) => x.name === 'Parse Command'); n.parameters.jsCode = n.parameters.jsCode.replace(/const AUTHORIZED_CHAT_ID = 100000001;/, 'const AUTHORIZED_CHAT_ID = <NUMERIC_ID>;'); })],
  ['W-12', 'sanitizer placeholder pasted into a JSON example', (r) => edit(r, 'workflows/human-approval/P12_Approval_Callback_Handler_v2_5_7.sanitized.json', (d) => { const n = d.nodes.find((x) => x.name === 'Callback Dispatch Trigger'); n.parameters.jsonExample = n.parameters.jsonExample.replace('"update_id": 100000001', '"update_id": <NUMERIC_ID>'); })],
  ['W-13', 'sanitizer placeholder in a node id', (r) => edit(r, VERIFY, (d) => { d.nodes[1].id = '<GOOGLE_FILE_ID>'; })],
  ['W-13', 'sanitizer placeholder in a condition id', (r) => edit(r, VERIFY, (d) => { const n = d.nodes.find((x) => x.parameters && x.parameters.conditions && Array.isArray(x.parameters.conditions.conditions)); n.parameters.conditions.conditions[0].id = '<GOOGLE_FILE_ID>'; })],
  ['W-13', 'two nodes share one id', (r) => edit(r, VERIFY, (d) => { d.nodes[2].id = d.nodes[1].id; })],
  ['W-10', '16-hex message id left in a code comment', (r) => edit(r, VERIFY, (d) => { const n = d.nodes.find((x) => x.parameters && x.parameters.jsCode); n.parameters.jsCode = '// seen on 19a7cd02be4f8c31\n' + n.parameters.jsCode; })],
  ['W-14', 'letters-only 16-character production workflow id in a non-Execute-Workflow node', (r) => edit(r, PING, (d) => { d.nodes[1].parameters.workflowId = { __rl: true, mode: 'id', value: 'TqKwMzPnRbLxVcHd' }; })],
  ['W-14', 'cachedResultName kept on a workflow reference', (r) => edit(r, MSC, (d) => { execNode(d).parameters.workflowId.cachedResultName = 'P12 - Audit Chain Verify'; })],
  ['W-14', 'cachedResultUrl with an n8n editor path', (r) => edit(r, MSC, (d) => { execNode(d).parameters.workflowId.cachedResultUrl = '/workflow/' + execNode(d).parameters.workflowId.value; })],
  ['W-14', 'n8n editor path with a real-looking id in a sticky note', (r) => edit(r, SINK, (d) => { d.nodes[0].notes = 'see /workflow/TqKwMzPnRbLxVcHd'; })],
];

let pass = 0, fail = 0;
for (const [code, title, mutate] of CASES) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-nc-'));
  fs.cpSync(path.join(REPO, 'workflows'), path.join(tmp, 'workflows'), { recursive: true });
  mutate(tmp);
  const r = spawnSync(process.execPath, [GUARD, '--root', tmp], { encoding: 'utf8' });
  const caught = r.status === 1 && new RegExp(`^FAIL ${code} `, 'm').test(r.stdout);
  if (caught) { pass++; console.log(`PASS NC ${code} caught: ${title}`); } else { fail++; console.log(`FAIL NC ${code} NOT caught: ${title}\n${r.stdout.slice(0, 400)}`); }
  fs.rmSync(tmp, { recursive: true, force: true });
}
const clean = spawnSync(process.execPath, [GUARD], { encoding: 'utf8' });
if (clean.status === 0) { pass++; console.log('PASS NC baseline: unmodified repository passes'); } else { fail++; console.log('FAIL NC baseline: unmodified repository fails'); }
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
