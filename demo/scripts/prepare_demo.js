#!/usr/bin/env node
// Prepare isolated demonstrations from the sanitized workflows. Node 20+, no dependencies.
//
// It never edits workflows/ in place. It writes, into <out>:
//   - workflows/*.json     demo copies of the production workflows: placeholder credential ids ->
//                           demo credentials, <GOOGLE_FILE_ID> -> the synthetic workbook, sheet
//                           references -> named tabs, redacted URLs -> local endpoints;
//                           plus small harness workflows named "DEMO HARNESS – …" (not production);
//   - credentials.json     dummy credentials (fake tokens that only the local mocks accept);
//   - state/workbooks.json synthetic Google Sheets content for the mock;
//   - ids.json             workflow ids for the scenario scripts.
// Export ids are kept, so cross-workflow references (workflows/references.json) resolve unchanged.
// The production logic (Code nodes, IF conditions, SQL, prompts) is copied unchanged; the script
// fails if any jsCode differs from the source file.
//
// Usage: node prepare_demo.js --out <dir> [--demo a,b,c] [--n8n http://127.0.0.1:5678]
//        [--pg-port 5433] [--ollama http://127.0.0.1:11434] [--paperless http://127.0.0.1:8000] [--rows 8]
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? a.concat([[v.slice(2), arr[i + 1]]]) : a), []));
const OUT = path.resolve(args.out || './demo-run');
const N8N = (args.n8n || 'http://127.0.0.1:5678').replace(/\/$/, '');
const DEMOS = String(args.demo || 'a').toLowerCase().split(',');
const ROWS = Number(args.rows || 8);
const PG_PORT = Number(args['pg-port'] || 5433);
const OLLAMA = (args.ollama || 'http://127.0.0.1:11434').replace(/\/$/, '');
const PAPERLESS = (args.paperless || 'http://127.0.0.1:8000').replace(/\/$/, '');
const REPO = path.resolve(__dirname, '..', '..');
const WB = 'demo-p12-workbook';
const SINK_PATH = 'demo-audit-sink'; // fixed in the sanitized Audit Sink export
const AUDIT_KEY = { name: 'X-Audit-Key', value: 'demo-only-key' };

const W = (f) => `workflows/${f}.sanitized.json`;
const SETS = {
  a: { sink: W('audit-governance/P12_Audit_Sink_v1_5'), verify: W('audit-governance/P12_Audit_Chain_Verify_v2_1_9'), rechainer: W('audit-governance/P12_Audit_Chain_Re-Chainer_v2_6') },
  b: { sink: W('audit-governance/P12_Audit_Sink_v1_5'), verify: W('audit-governance/P12_Audit_Chain_Verify_v2_1_9'), gate: W('human-approval/P12_Approval_Gate_v2_0_14'), callback: W('human-approval/P12_Approval_Callback_Handler_v2_5_7'), msc: W('human-approval/P12_Master_Switch_Control_v4_4'), done_handler: W('human-approval/P12_FollowUp_Done_Callback_Handler_v1_5') },
  c: { ping_intake: W('monitoring-recovery/P12_Ping_Intake_v1_0_1'), ping_monitor: W('monitoring-recovery/P12_Ping_Monitor_v1_0_2'), ler: W('monitoring-recovery/P12_Local_Error_Reporter_v1_4'), sms_intake: W('privacy-local/P12_SMS_Intake_v1_13'), sms_processor: W('privacy-local/P12_SMS_Processor_v1_6_2') },
  d: { doc_classifier: W('privacy-local/P12_Document_Sensitivity_Classifier_v1_13_5'), bridge_sender: W('privacy-local/P12_Bridge_Sender_v1_2'), bridge_reader: W('integration-sync/P12_Bridge_Reader_v1_4'), bridge_purge: W('integration-sync/P12_Bridge_Purge_v1_1') },
};
// Sheet tabs for nodes whose sheet is referenced by gid (or by a production name) in the export.
const SHEET_BY_NODE = {
  'Write Invalid to _DLQ': '_DLQ', 'Fallback to _DLQ': '_DLQ', 'Append to Audit Log': 'Audit Log',
  'Update Config PASS': '_Config', 'Update Config FAIL': '_Config',
  'Lookup Approval Config': 'Approval_Config', 'Write Approval_Log Pending': 'Approval_Log', 'Update Approval_Log Decision': 'Approval_Log',
  'Lookup Approval_Log Row': 'Approval_Log', 'Update Approval_Log Row': 'Approval_Log', 'Record Toggle Audit Failure': 'Toggle_Audit_Failures',
  'Mark MAQ Done': 'Main Action Queue', 'Record Audit Failure': 'Toggle_Audit_Failures',
  'Append to Sheet': 'Bridge_Obligations', // Bridge Sender: a separate cloud spreadsheet in production
  'Read Bridge Sheet': 'Bridge_Obligations', 'Mark Processed': 'Bridge_Obligations', 'Delete Row': 'Bridge_Obligations', // Bridge Reader and Purge
  'Record Abandoned Push': '_ErrorReports',
};
// Paperless-ngx endpoints for the Document Sensitivity Classifier, whose URLs are redacted in the export.
const PAPERLESS_PATHS = {
  'Get Next Untagged Doc': '/api/documents/', 'Apply Tag (Paperless)': '/api/documents/bulk_edit/', 'Autoname PATCH': '/api/documents/',
  'Get CSRF Cookie': '/api/demo-csrf/', 'Search Correspondent': '/api/correspondents/?name__iexact=', 'Create Correspondent': '/api/correspondents/',
  'Patch Correspondent': '/api/documents/', 'Get Correspondent List': '/api/correspondents/?page_size=1000',
};
const CREDS = {
  googleSheetsOAuth2Api: { id: 'demoCredSheets01', name: 'DEMO Google Sheets (mock)', data: { clientId: 'demo', clientSecret: 'demo', oauthTokenData: { access_token: 'mock-access-token', refresh_token: 'mock-refresh-token', token_type: 'Bearer', expires_in: 315360000, expiry_date: Date.now() + 315360000000, scope: 'https://www.googleapis.com/auth/spreadsheets' } } },
  telegramApi: { id: 'demoCredTelegrm1', name: 'DEMO Telegram (mock)', data: { accessToken: '000000:demo-token' } },
  httpHeaderAuth: { id: 'demoCredAuditKy1', name: 'DEMO audit header (local only)', data: AUDIT_KEY },
  postgres: { id: 'demoCredPostgr01', name: 'DEMO Postgres (local)', data: { host: '127.0.0.1', port: PG_PORT, database: 'p12demo', user: 'p12demo', password: 'demo-only', ssl: 'disable', allowUnauthorizedCerts: false, sshTunnel: false } }, // pragma: allowlist secret (demo-only dummy values for local mocks)
  googleApi: { id: 'demoCredGsvcAcc1', name: 'DEMO Google service account (mock)', data: { email: 'demo-bridge@demo-project.iam.gserviceaccount.example', privateKey: crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) } }, // key generated per run; only the local token mock sees the signed assertion
  googleTasksOAuth2Api: { id: 'demoCredGTasks01', name: 'DEMO Google Tasks (mock)', data: { clientId: 'demo', clientSecret: 'demo', oauthTokenData: { access_token: 'mock-access-token', refresh_token: 'mock-refresh-token', token_type: 'Bearer', expires_in: 3600 } } }, // pragma: allowlist secret (demo-only dummy values for local mocks)
  openAiApi: { id: 'demoCredOpenAI01', name: 'DEMO OpenAI (mock)', data: { apiKey: 'sk-demo-not-a-key', url: 'https://api.openai.com/v1' } }, // pragma: allowlist secret (demo-only dummy values for local mocks)
};

const PAPERLESS_CRED = { id: 'demoCredPaperls1', name: 'DEMO Paperless token (mock)', type: 'httpHeaderAuth', data: { name: 'Authorization', value: 'Token demo-paperless-token' } };
const FIELDS = ['timestamp', 'execution_id', 'workflow_name', 'event_type', 'severity', 'entity_id', 'entity_type', 'actor', 'result', 'duration_ms', 'error_code', 'error_message', 'metadata', 'trace_id', 'payload_hash', 'approval_level', 'approval_evidence'];
const GENESIS = 'genesis_v1_2026-05-04'; // must match the GENESIS_SENTINEL in Walk Chain
function chainedRows(n) {
  const rows = []; let prev = GENESIS;
  for (let i = 0; i < n; i++) {
    const r = { timestamp: `2026-01-0${1 + (i % 9)}T0${i % 10}:00:00.000Z`, execution_id: `synthetic-${1000 + i}`, workflow_name: 'Demo Workflow',
      event_type: i % 3 === 0 ? 'task.created' : 'email.classified', severity: 'info', entity_id: `demo-entity-${i}`, entity_type: 'demo', actor: 'system', result: 'success',
      duration_ms: String(100 + i), error_code: '', error_message: '', metadata: '{}', trace_id: `trace-${i}`, payload_hash: '', approval_level: '', approval_evidence: '' };
    r.chain_hash = crypto.createHash('sha256').update(prev + FIELDS.map((f) => `${f}=${r[f] || ''}`).join('|')).digest('hex').slice(0, 16);
    prev = r.chain_hash; rows.push(r);
  }
  return rows;
}
function workbook() {
  const header = FIELDS.concat(['chain_hash']);
  return { [WB]: { title: 'P12 demo workbook (synthetic)', sheets: [
    { sheetId: 0, title: '_Config', values: [['key', 'value', 'notes'], ['MASTER_SWITCH', 'ON', ''], ['chain_verification_status', '', ''], ['rechainer_lock', '', ''], ['rechainer_status', '', '']] },
    { sheetId: 1, title: 'Audit Log', values: [header].concat(chainedRows(ROWS).map((r) => header.map((h) => r[h] || ''))) },
    { sheetId: 2, title: 'Audit Log Archive', values: [header] },
    { sheetId: 3, title: '_DLQ', values: [['timestamp', 'source', 'raw_payload', 'error_message', 'retry_count']] },
    { sheetId: 4, title: 'Approval_Config', values: [['action_type', 'tier_level', 'timeout_business_seconds', 'timeout_nonbusiness_seconds', 'description'],
      ['demo_tier1', '1', '120', '120', 'synthetic tier 1 action'], ['demo_tier1_short', '1', '5', '5', 'synthetic tier 1 action with a 5 s timeout'],
      ['demo_tier0', '0', '', '', 'synthetic tier 0 action (audited bypass)'], ['demo_tier2', '2', '', '', 'synthetic tier 2 action (not implemented, fails closed)']] },
    { sheetId: 5, title: 'Approval_Log', values: [['correlation_id', 'action_type', 'payload_hash', 'payload_summary', 'tier_level', 'request_timestamp', 'status', 'caller_workflow_id', 'caller_execution_id', 'override_invoked', 'hash_verification_result', 'resume_url', 'decision_timestamp', 'approver', 'override_reason', 'telegram_message_id', 'decision_latency_seconds']] },
    { sheetId: 6, title: 'Toggle_Audit_Failures', values: [['report_id', 'workflow_name', 'node_name', 'error_message', 'occurred_at', 'disposition', 'disposition_at']] },
    { sheetId: 9, title: '_ErrorReports', values: [['report_id', 'workflow_name', 'node_name', 'error_message', 'occurred_at', 'disposition', 'disposition_at']] },
    { sheetId: 8, title: 'Bridge_Obligations', values: [['event_id', 'doc_id', 'obligation_type', 'due_date', 'amount', 'correspondent', 'doc_title', 'status', 'created_at', 'processed_at']] },
    { sheetId: 7, title: 'Main Action Queue', values: [['MessageId', 'Subject', 'Done?', 'Done At', 'ReminderSent?'], ['demo-reminder-1', 'Synthetic follow-up', '', '', 'first']] },
  ] } };
}

// Columns each Sheets node declares in its schema, per tab; n8n refuses to write if any is missing.
const declaredColumns = {};
const exportIdOf = (file) => JSON.parse(fs.readFileSync(path.join(REPO, file), 'utf8')).id;
function prepareWorkflow(src) {
  const wf = JSON.parse(fs.readFileSync(path.join(REPO, src), 'utf8'));
  const original = JSON.stringify(wf.nodes.map((n) => (n.parameters && n.parameters.jsCode) || null));
  wf.name = 'DEMO ' + wf.name; wf.active = false;
  for (const n of wf.nodes) {
    for (const type of Object.keys(n.credentials || {})) {
      if (!CREDS[type]) throw new Error(`no demo credential for ${type} (node ${n.name})`);
      const c = (type === 'httpHeaderAuth' && PAPERLESS_PATHS[n.name]) ? PAPERLESS_CRED : CREDS[type];
      n.credentials[type] = { id: c.id, name: c.name };
    }
    const p = n.parameters || {};
    if (n.type === 'n8n-nodes-base.googleSheets') {
      p.documentId = { __rl: true, mode: 'id', value: WB };
      const title = SHEET_BY_NODE[n.name] || (p.sheetName && p.sheetName.mode === 'name' ? p.sheetName.value : null);
      if (!title) throw new Error(`no sheet mapping for node ${n.name}`);
      p.sheetName = { __rl: true, mode: 'name', value: title };
      for (const c of (p.columns && p.columns.schema) || []) if (c.id && c.id !== 'row_number') (declaredColumns[title] = declaredColumns[title] || []).push(c.id);
    }
    if (n.type === 'n8n-nodes-base.googleTasks' && p.task === '<OPAQUE_ID>') p.task = 'demo-tasklist';
    if (n.type === 'n8n-nodes-base.webhook') n.webhookId = 'demo-webhook-' + p.path;
    if (n.type === 'n8n-nodes-base.telegramTrigger') n.webhookId = 'demo-telegram-trigger';
    if (n.type === 'n8n-nodes-base.httpRequest' && typeof p.url === 'string') {
      if (PAPERLESS_PATHS[n.name]) {
        p.url = p.url.replace('<REDACTED_URL>', PAPERLESS + PAPERLESS_PATHS[n.name]);
        for (const h of (p.headerParameters && p.headerParameters.parameters) || []) if (h.value === '<REDACTED_URL>') h.value = PAPERLESS + '/';
      }
      if (p.url === '<REDACTED_URL>') p.url = /^Audit/.test(n.name) ? `${N8N}/webhook/${SINK_PATH}` : `${N8N}/webhook/demo-excluded-stub`; // excluded targets: not served
      p.url = p.url.replace('http://<LOCAL_SERVICE>', OLLAMA);
    }
  }
  // CLI `n8n execute` needs a manual (or Execute Workflow) trigger. Schedule-only workflows get an
  // extra "DEMO Manual Trigger" wired to the same first node(s) as the schedule. Logic is unchanged.
  const startable = wf.nodes.some((n) => /manualTrigger|executeWorkflowTrigger/.test(n.type));
  const schedule = wf.nodes.find((n) => n.type === 'n8n-nodes-base.scheduleTrigger');
  if (!startable && schedule && wf.connections[schedule.name]) {
    wf.nodes.push({ id: '00000000-0000-4000-8000-de00000000ff', name: 'DEMO Manual Trigger', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [schedule.position[0], schedule.position[1] + 200], parameters: {} });
    wf.connections['DEMO Manual Trigger'] = JSON.parse(JSON.stringify(wf.connections[schedule.name]));
  }
  const after = JSON.stringify(wf.nodes.filter((n) => n.name !== 'DEMO Manual Trigger').map((n) => (n.parameters && n.parameters.jsCode) || null));
  if (after !== original) throw new Error(`Code-node JavaScript changed in ${src}`);
  return wf;
}

// Harness workflows: clearly not production. They only start production workflows or fail on purpose.
function harnessApprovalCaller(gateId) {
  return { id: 'pfde00000000b001', name: 'DEMO HARNESS – approval request caller (not production)', active: false, settings: { executionOrder: 'v1' }, pinData: {}, connections: {
    'Request Webhook': { main: [[{ node: 'Unwrap Body', type: 'main', index: 0 }]] }, 'Unwrap Body': { main: [[{ node: 'Call Approval Gate', type: 'main', index: 0 }]] } },
  nodes: [
    { id: '00000000-0000-4000-8000-de0000000b01', name: 'Request Webhook', type: 'n8n-nodes-base.webhook', typeVersion: 2, position: [0, 0], webhookId: 'demo-webhook-demo-approval-request', parameters: { httpMethod: 'POST', path: 'demo-approval-request', responseMode: 'onReceived', options: {} } },
    { id: '00000000-0000-4000-8000-de0000000b02', name: 'Unwrap Body', type: 'n8n-nodes-base.code', typeVersion: 2, position: [220, 0], parameters: { jsCode: 'return [{ json: $input.first().json.body }];' } },
    { id: '00000000-0000-4000-8000-de0000000b03', name: 'Call Approval Gate', type: 'n8n-nodes-base.executeWorkflow', typeVersion: 1.2, position: [440, 0], parameters: { workflowId: { __rl: true, mode: 'id', value: gateId }, workflowInputs: { mappingMode: 'passThrough', value: {} }, options: { waitForSubWorkflow: false } } },
  ] };
}
function harnessFailing(lerId) {
  return { id: 'pfde00000000c001', name: 'DEMO HARNESS – failing workflow (not production)', active: false, settings: { executionOrder: 'v1', errorWorkflow: lerId }, pinData: {}, connections: {
    'Fail Webhook': { main: [[{ node: 'Throw', type: 'main', index: 0 }]] } },
  nodes: [
    { id: '00000000-0000-4000-8000-de0000000c01', name: 'Fail Webhook', type: 'n8n-nodes-base.webhook', typeVersion: 2, position: [0, 0], webhookId: 'demo-webhook-demo-fail', parameters: { httpMethod: 'POST', path: 'demo-fail', responseMode: 'onReceived', options: {} } },
    { id: '00000000-0000-4000-8000-de0000000c02', name: 'Throw', type: 'n8n-nodes-base.code', typeVersion: 2, position: [220, 0], parameters: { jsCode: "throw new Error('DEMO deliberate failure: ' + (($input.first().json.body || {}).reason || 'unspecified'));" } },
  ] };
}

fs.mkdirSync(path.join(OUT, 'workflows'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'state'), { recursive: true });
const ids = {}; const files = new Set();
for (const d of DEMOS) { if (!SETS[d]) throw new Error(`unknown demo ${d}`); for (const [k, f] of Object.entries(SETS[d])) { ids[k] = exportIdOf(f); files.add(f); } }
for (const f of files) fs.writeFileSync(path.join(OUT, 'workflows', path.basename(f).replace('.sanitized', '.demo')), JSON.stringify(prepareWorkflow(f), null, 2));
if (DEMOS.includes('b')) { const h = harnessApprovalCaller(ids.gate); ids.approval_caller = h.id; fs.writeFileSync(path.join(OUT, 'workflows', 'HARNESS_approval_caller.demo.json'), JSON.stringify(h, null, 2)); }
if (DEMOS.includes('c')) { const h = harnessFailing(ids.ler); ids.failing = h.id; fs.writeFileSync(path.join(OUT, 'workflows', 'HARNESS_failing_workflow.demo.json'), JSON.stringify(h, null, 2)); }
fs.writeFileSync(path.join(OUT, 'credentials.json'), JSON.stringify(Object.entries(CREDS).map(([type, c]) => ({ id: c.id, name: c.name, type, data: c.data })).concat([PAPERLESS_CRED]), null, 2));
const wbook = workbook();
for (const sh of wbook[WB].sheets) for (const col of declaredColumns[sh.title] || []) if (!sh.values[0].includes(col)) sh.values[0].push(col);
fs.writeFileSync(path.join(OUT, 'state', 'workbooks.json'), JSON.stringify(wbook, null, 2));
fs.writeFileSync(path.join(OUT, 'ids.json'), JSON.stringify(ids, null, 2));
console.log(`prepared demo(s) ${DEMOS.join(',')}: ${fs.readdirSync(path.join(OUT, 'workflows')).length} workflows, credentials and fixtures in ${OUT}`);
