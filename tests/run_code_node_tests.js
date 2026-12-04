// Functional tests of production Code-node logic, executed outside n8n with synthetic data.
// The JavaScript under test is read verbatim from the sanitized workflow exports in ../workflows.
// Usage: node tests/run_code_node_tests.js   (Node 20+, no dependencies)
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const WF = path.join(__dirname, '..', 'workflows');
function findFile(prefix) { return path.join(WF, fs.readdirSync(WF, { recursive: true }).find(f => path.basename(f).startsWith(prefix))); }
function code(file, node) {
  const d = JSON.parse(fs.readFileSync(findFile(file), 'utf8'));
  const n = d.nodes.find(x => x.name === node);
  if (!n) throw new Error('node not found: ' + node);
  return n.parameters.jsCode;
}
// Minimal n8n Code-node runtime: $input, $('Node'), require.
function run(js, inputItems, refs) {
  const $input = { all: () => inputItems.map(j => ({ json: j })), first: () => ({ json: inputItems[0] }) };
  const $ = (name) => { if (!(name in refs)) throw new Error('no ref ' + name); const rows = refs[name];
    return { all: () => rows.map(j => ({ json: j })), first: () => ({ json: rows[0] }) }; };
  return new Function('$input', '$', 'require', js)($input, $, require);
}
let pass = 0, fail = 0;
function check(name, cond, detail) { if (cond) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, detail || ''); } }

// ---------- Audit Chain Verify – Walk Chain ----------
const WALK = code('P12_Audit_Chain_Verify', 'Walk Chain');
const FIELDS = ['timestamp','execution_id','workflow_name','event_type','severity','entity_id','entity_type','actor','result','duration_ms','error_code','error_message','metadata','trace_id','payload_hash','approval_level','approval_evidence'];
function chain(n, seed) {
  const rows = []; let prev = seed || 'genesis_v1_2026-05-04';
  for (let i = 0; i < n; i++) {
    const r = { timestamp: '2026-01-0' + (1 + (i % 9)) + 'T00:00:00Z', execution_id: 'synthetic-' + i, workflow_name: 'Demo Workflow',
      event_type: 'demo.event', severity: 'info', actor: 'system', result: 'ok' };
    const data = FIELDS.map(f => `${f}=${r[f] || ''}`).join('|');
    r.chain_hash = crypto.createHash('sha256').update(prev + data).digest('hex').slice(0, 16);
    prev = r.chain_hash; rows.push(r);
  }
  return rows;
}
const NOCFG = { 'Read Anchor Config': [] };
let rows = chain(6);
let out = run(WALK, rows, { ...NOCFG, 'Read Archive Log': [] })[0].json;
check('ACV-1 intact chain of 6 rows -> PASS', out.verification_result === 'PASS', out.verification_result);
let t = JSON.parse(JSON.stringify(rows)); t[3].result = 'tampered';
out = run(WALK, t, { ...NOCFG, 'Read Archive Log': [] })[0].json;
check('ACV-2 one edited field in row 4 -> FAIL', out.verification_result === 'FAIL', out.verification_result);
rows = chain(5);
out = run(WALK, rows.slice(3), { ...NOCFG, 'Read Archive Log': rows.slice(0, 3) })[0].json;
check('ACV-3 archive(3)+live(2) intact -> PASS across the seam', out.verification_result === 'PASS', out.verification_result);
out = run(WALK, rows.slice(4), { ...NOCFG, 'Read Archive Log': rows.slice(0, 3) })[0].json;
check('ACV-4 row lost at the archive/live seam -> FAIL_STITCH', out.verification_result === 'FAIL_STITCH', out.verification_result);
out = run(WALK, rows, { 'Read Anchor Config': [{ key: 'anchor_row', value: '3' }, { key: 'anchor_chain_hash', value: 'ffffffffffffffff' }], 'Read Archive Log': [] })[0].json;
check('ACV-5 configured anchor hash absent -> FAIL_ANCHOR_NOT_FOUND', out.verification_result === 'FAIL_ANCHOR_NOT_FOUND', out.verification_result);
out = run(WALK, rows, { 'Read Anchor Config': [{ key: 'anchor_row', value: '3' }, { key: 'anchor_chain_hash', value: rows[1].chain_hash }], 'Read Archive Log': [] })[0].json;
check('ACV-6 valid anchor, intact tail -> PASS_WITH_DEBT', out.verification_result === 'PASS_WITH_DEBT', out.verification_result);

// ---------- Audit Sink – Validate Required Fields + Decide Response ----------
const VALIDATE = code('P12_Audit_Sink', 'Validate Required Fields');
const DECIDE = code('P12_Audit_Sink', 'Decide Response');
const ok = { workflow_name: 'Demo', event_type: 'demo.event', severity: 'INFO' };
let v = run(VALIDATE, [{ body: { events: [ok, { ...ok, severity: 'loud' }, { event_type: 'x' }] } }], {});
let d2 = run(DECIDE, v.map(i => i.json), {})[0].json;
check('AS-1 mixed batch of 3 -> 1 accepted, 2 rejected, one response (204 path)', d2.accepted === 1 && d2.rejected === 2 && d2.all_invalid === false, JSON.stringify(d2));
v = run(VALIDATE, [{ body: { events: [] } }], {});
d2 = run(DECIDE, v.map(i => i.json), {})[0].json;
check('AS-2 empty batch -> surfaced as invalid (400 path), never silent', d2.all_invalid === true && v.length === 1, JSON.stringify(d2));
v = run(VALIDATE, [{ body: ok }], {});
check('AS-3 single legacy event (no events array) still accepted', v.length === 1 && v[0].json.valid === true, JSON.stringify(v[0].json).slice(0, 120));

// ---------- Digit-run masking (Commitments Extraction "G5 Mask Body", Email Classification "PII Redact") ----------
// Documents ACTUAL behaviour, including limitations: masking is partial data minimization, not anonymization.
const MASK = code('P12_Commitments_Extraction', 'G5 Mask Body');
const REDACT = code('P12_Email_Classification', 'PII Redact (safety-net)');
const m = (body) => run(MASK, [{ Body: body }], {})[0].json.Body;
check('MK-1 contiguous 16-digit run -> length-preserved, last 4 kept', m('acct 4111111111111111 due') === 'acct xxxxxxxxxxxx1111 due', m('acct 4111111111111111 due'));
check('MK-2 6-digit run is NOT masked (threshold is 7)', m('code 123456') === 'code 123456');
check('MK-3 LIMITATION: digits separated by spaces are NOT masked', m('4111 1111 1111 1111') === '4111 1111 1111 1111');
check('MK-4 LIMITATION: dashed identifiers (e.g. 123-45-6789) are NOT masked', m('123-45-6789') === '123-45-6789');
check('MK-5 empty / missing body -> empty string, no crash', m(undefined) === '');
const r = run(REDACT, [{ BodyExcerpt: 'ref 98765432100', Subject: 'Invoice 98765432100' }], {})[0].json;
check('MK-6 safety-net redactor masks the body only; the Subject is not masked', r.BodyExcerpt === 'ref xxxxxxx2100' && r.Subject === 'Invoice 98765432100', JSON.stringify(r));


// ---------- Email Classification – task gate ordering ("Compute Derivation (Stage 1 + Stage 2)") ----------
// Deterministic rules only; no model call. In the public copy the Inquiry gate is a synthetic
// business-priority rule (see workflow-catalog.md); its structure and ordering match production.
const DERIVE = code('P12_Email_Classification', 'Compute Derivation (Stage 1 + Stage 2)');
function gate(from, bucket, text, priority) {
  const up = { MessageId: 'm1', From: from, Subject: text, Body: text, _matched_action: 'NO_MATCH' };
  const ie = { MessageId: 'm1', priority: priority || 'High', bucket, who_moves_next: 'Me', action_needed: 'Reply' };
  return run(DERIVE, [ie], { 'Apply Item F Layer 1': [up] })[0].json;
}
let g = gate('no-reply@vendor.example', 'Inquiry', 'Quote request for 40 units');
check('EC-1 Inquiry gate runs before machine-sender suppression -> task, topic:A_commercial', g._create_task === 'Yes' && g._task_gate_reason === 'topic:A_commercial', g._task_gate_reason);
g = gate('client@example.com', 'Inquiry', 'Following up on our call');
check('EC-2 Inquiry without a topic match -> no task, topic:no_AB_match', g._create_task === 'No' && g._task_gate_reason === 'topic:no_AB_match', g._task_gate_reason);
g = gate('alerts@bank.example', 'Financial-Signal', 'Your account was charged off');
check('EC-3 adverse credit notice with no amount or date -> financial_signal_override, kept in the banking lane', g._create_task === 'Yes' && g._task_gate_reason === 'financial_signal_override:adverse_credit_event' && g._banking_lane === 'Yes', g._task_gate_reason);
g = gate('deals@shop.example', 'Promotion', 'Save $150 today');
check('EC-4 promotion carrying an amount stays suppressed (bucket containment, not anchor)', g._create_task === 'No' && g._queue_decision === 'Ignore', g._task_gate_reason);
g = gate('notifications@service.example', 'Work', 'Weekly report ready');
check('EC-5 machine sender on an actionable bucket -> suppressed, machine_sender', g._create_task === 'No' && g._task_gate_reason === 'machine_sender', g._task_gate_reason);
g = gate('colleague@example.com', 'Work', 'Can you review the draft?');
check('EC-6 human sender, High, Active -> task, pass:human_or_actionable', g._create_task === 'Yes' && g._task_gate_reason === 'pass:human_or_actionable', g._task_gate_reason);


// ---------- Per-item Code nodes ($json / $itemIndex runtime) ----------
function runItem(js, json, refs) {
  const $ = (name) => { if (!(name in refs)) throw new Error('no ref ' + name); const rows = refs[name];
    return { all: () => rows.map(j => ({ json: j })), first: () => ({ json: rows[0] }),
             itemMatching: (i) => ({ json: rows[i] }), item: { json: rows[0] } }; };
  return new Function('$json', '$itemIndex', '$', 'require', js)(json, 0, $, require);
}

// ---------- Ping Monitor – Judge (phone liveness, local) ----------
const JUDGE = code('P12_Ping_Monitor', 'Judge');
const pm = (o) => runItem(JUDGE, { enabled: true, last_ping_at: '2026-01-01T00:00:00Z', since_start_min: '60', since_alert_min: '999', gap_min: '5', battery_level: '80', ...o }, {});
let pr = pm({ gap_min: '40' });
check('PM-1 ping gap of 40 min (cadence 10) -> heartbeat-gap alert', pr && /heartbeat gap/i.test(pr.json.text), JSON.stringify(pr));
check('PM-2 kill switch off -> no alert even with a gap (the monitor is gated)', pm({ enabled: false, gap_min: '40' }) === null);
check('PM-3 last alert under 2 h ago -> suppressed (anti-spam)', pm({ gap_min: '40', since_alert_min: '30' }) === null);
check('PM-4 first window after monitor start -> suppressed', pm({ gap_min: '40', since_start_min: '10' }) === null);
pr = pm({ battery_level: '5' });
check('PM-5 battery 5% with pings arriving -> low-battery alert', pr && /battery low/i.test(pr.json.text), JSON.stringify(pr));

// ---------- Audit Verify Heartbeat – Check Staleness (dead-man's switch) ----------
const STALE = code('P12_Audit_Verify_Heartbeat', 'Check Staleness');
const hb = (value) => run(STALE, [{ key: 'chain_verification_status', value }], {});
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
check('HB-1 verifier completed 2 days ago -> no message', hb('PASS ' + daysAgo(2)).length === 0);
let h = hb('PASS ' + daysAgo(10));
check('HB-2 last completion 10 days ago (threshold 8) -> alert', h.length === 1 && /threshold 8d/.test(h[0].json.text), JSON.stringify(h));
h = hb('');
check('HB-3 status key empty -> alert (missing is treated as failure, not as healthy)', h.length === 1 && /missing/.test(h[0].json.text), JSON.stringify(h));

// ---------- Local Error Reporter – Decide Send or Suppress + Build Error Record ----------
const DECIDE_LER = code('P12_Local_Error_Reporter', 'Decide Send or Suppress');
const RECORD_LER = code('P12_Local_Error_Reporter', 'Build Error Record');
let ld = runItem(DECIDE_LER, {}, { 'Build State Read': [{ _wf_name: 'Demo WF' }] }).json;
check('LER-1 first error of a workflow (no state row) -> send', ld._send === true && ld._suppressed_prior === 0, JSON.stringify(ld));
ld = runItem(DECIDE_LER, { workflow_name: 'Demo WF', window_open: false, suppressed_count: '3' }, { 'Build State Read': [{ _wf_name: 'Demo WF' }] }).json;
check('LER-2 repeat inside the 15-min window -> suppress, prior suppressed count carried', ld._send === false && ld._suppressed_prior === 3, JSON.stringify(ld));
const rec = runItem(RECORD_LER, {}, { 'Error Trigger': [{ execution: { error: { message: 'x'.repeat(500) } } }], 'Decide Send or Suppress': [ld] }).json;
check('LER-3 durable record built even without a node name; message capped at 300 chars', rec.p_node === 'unknown node' && rec.p_msg.length === 300 && rec._send === false, JSON.stringify(rec).slice(0, 120));


// ---------- Document Sensitivity Classifier – what leaves the host for the Nano Match call ----------
// Request-capture tests: the production Parse + Fail-Safe code decides the branch, and the
// production Nano Match request expression is evaluated on synthetic data. Document text stays
// local; the derived description, sender names and the known-correspondent list do not.
const DSC = 'P12_Document_Sensitivity_Classifier';
const PARSE_DSC = code(DSC, 'Parse + Fail-Safe');
const NANO_EXPR = (() => {
  const d = JSON.parse(fs.readFileSync(findFile(DSC), 'utf8'));
  const b = d.nodes.find((n) => n.name === 'Nano Match').parameters.jsonBody;
  return b.replace(/^=\{\{\s*/, '').replace(/\s*\}\}\s*$/, '');
})();
const DOC_TEXT = 'SYNTHETIC FULL DOCUMENT TEXT: patient record 4471, diagnosis details, account 99887766';
const KNOWN = [{ id: 1, name: 'County Tax Collector' }, { id: 2, name: 'City Water Utility' }];
function dsc(model, extra) {
  const ex = { doc_id: 7, title: 'scan_0007', is_scanner_default: true, has_correspondent: false, content: DOC_TEXT, ...(extra || {}) };
  return runItem(PARSE_DSC, { response: JSON.stringify(model) }, {
    'Attach Corr List': [{ corr_map: KNOWN, alias_rows: [] }], 'Extract Doc': [ex], 'Keyword Short-Circuit': [{ keyword_sensitive: false }],
  })[0].json;
}
// Known-list inputs of DSC v1.13.3: Paperless document counts and the local p12_doc_egress 'full' set.
const DOC_COUNT = [{ id: 1, name: 'County Tax Collector', document_count: 3 }, { id: 2, name: 'City Water Utility', document_count: 0 }, { id: 3, name: 'Valley Clinic Billing', document_count: 2 }];
const KNOWN3 = DOC_COUNT.map(({ id, name }) => ({ id, name }));
function nanoRequest(row, fullCorrs) {
  const refs = { 'Build Patch Body': [row], 'Attach Corr List': [{ corr_map: KNOWN3 }], 'Get Correspondent List': [{ results: DOC_COUNT }], 'Load Full Correspondents': (fullCorrs || []).map((c) => ({ correspondent: c })) };
  const $ = (name) => { const rows = refs[name]; return { all: () => rows.map((j) => ({ json: j })), item: { json: rows[0] } }; };
  return JSON.parse(new Function('$', `return ${NANO_EXPR};`)($));
}
const medical = { category: 'MEDICAL', confidence: 0.92, ambiguous_flag: false, suggested_title: 'Lab results Valley Clinic', correspondent_candidates: ['Valley Clinic', 'Valley Clinic Lab'], doc_description: 'Blood test results with abnormal values' };
let pr6 = dsc(medical);
check('DSC-1 sensitive doc, unknown sender -> egress class generic and NO cloud match (12.15 R4); description reduced to the category', pr6.bucket === 'sensitive' && pr6.egress_class === 'generic' && pr6.needs_nano === false && pr6.write_corr === true && pr6.doc_description === 'Official document (medical-related)', JSON.stringify({ b: pr6.bucket, e: pr6.egress_class, n: pr6.needs_nano, d: pr6.doc_description }));
const routine = { ...medical, category: 'ROUTINE', suggested_title: 'Gym membership invoice', correspondent_candidates: ['Riverside Gym'], doc_description: 'Monthly gym membership invoice' };
pr6 = dsc(routine);
let req = nanoRequest(pr6, ['County Tax Collector']); let user = req.messages[1].content;
check('DSC-2 routine doc, unknown sender -> one cloud match request with description, sender candidates and a known list of ONLY correspondents with a "full" document (R4\'): neither a sensitive-only nor a zero-document correspondent; never the document text or title',
  pr6.egress_class === 'full' && pr6.needs_nano === true && req.model === 'gpt-5.4-nano' && req.messages.length === 2 && /^DOCUMENT: Monthly gym membership invoice\nSENDER CANDIDATES: Riverside Gym\nKNOWN LIST:\nCounty Tax Collector$/.test(user)
  && !user.includes('Valley Clinic Billing') && !user.includes('SYNTHETIC FULL DOCUMENT') && !user.includes('Gym membership invoice'), JSON.stringify(user));
check('DSC-3 empty "full" table (warm-up) -> the known list is empty (fail closed)', nanoRequest(pr6, []).messages[1].content.split('KNOWN LIST:\n')[1] === '', JSON.stringify(nanoRequest(pr6, []).messages[1].content.split('KNOWN LIST:\n')[1]));
pr6 = dsc({ ...medical, correspondent_candidates: ['County Tax Collector'] });
check('DSC-4 sender matches a known correspondent locally -> no Nano call', pr6.needs_nano === false && pr6.corr_matched_id === 1, JSON.stringify({ n: pr6.needs_nano, id: pr6.corr_matched_id, layer: pr6.corr_match_layer }));
pr6 = dsc(medical, { has_correspondent: true });
check('DSC-5 document already has a correspondent -> correspondent branch (and Nano) skipped', pr6.write_corr === false, JSON.stringify({ w: pr6.write_corr }));
const fin = { ...routine, category: 'FINANCIAL', correspondent_candidates: ['County Tax Collector'] };
const eg = (m, kw) => runItem(PARSE_DSC, { response: JSON.stringify(m) }, { 'Attach Corr List': [{ corr_map: KNOWN, alias_rows: [] }], 'Extract Doc': [{ doc_id: 7, title: 'scan_0007', is_scanner_default: true, has_correspondent: false, content: DOC_TEXT }], 'Keyword Short-Circuit': [{ keyword_sensitive: !!kw }] })[0].json.egress_class;
const matrix = { financial: eg(fin), routine: eg(routine), legal: eg({ ...fin, category: 'LEGAL' }), medical: eg(medical), financial_keyword_lock: eg(fin, true), financial_ambiguous: eg({ ...fin, ambiguous_flag: true }), financial_low_confidence: eg({ ...fin, confidence: 0.5 }), invalid_category: eg({ ...fin, category: 'SPAM' }) };
check('DSC-6 egress class (12.15 R1\'): "full" only for confident FINANCIAL/ROUTINE without a keyword hit; LEGAL, MEDICAL, keyword lock, ambiguous, low confidence and invalid category -> generic',
  JSON.stringify(matrix) === JSON.stringify({ financial: 'full', routine: 'full', legal: 'generic', medical: 'generic', financial_keyword_lock: 'generic', financial_ambiguous: 'generic', financial_low_confidence: 'generic', invalid_category: 'generic' }), JSON.stringify(matrix));
const dd = (d) => dsc({ ...fin, obligation_type: 'bill', due_date: d, requires_action: true }).due_date;
const dates = { '2027-02-30': dd('2027-02-30'), '2027-04-31': dd('2027-04-31'), '2027-02-28': dd('2027-02-28'), '2028-02-29': dd('2028-02-29') };
check('DSC-7 impossible due dates are treated as missing, valid and leap dates kept (D-40 fix)', JSON.stringify(dates) === JSON.stringify({ '2027-02-30': '', '2027-04-31': '', '2027-02-28': '2027-02-28', '2028-02-29': '2028-02-29' }), JSON.stringify(dates));

// ---------- Bridge Sender – Shape Row: the egress allowlist (12.15 R3) and the G5 digit mask ----------
const SHAPE = code('P12_Bridge_Sender', 'Shape Row');
const shape = (egress_class, title, corr) => runItem(SHAPE, { id: 5, doc_id: 42, obligation_type: 'bill', due_date: '2027-01-01', amount: 10, correspondent: corr, doc_title: title, egress_class, created_at: '' }, {}).json;
const shaped = [null, undefined, 'generic', 'FULL ', 'Full', 'other'].map((c) => shape(c, 'Valley Clinic invoice', 'Valley Clinic'));
check('BS-1 egress class NULL, missing, generic or any unknown value -> generic title, empty sender (fail closed)', shaped.every((x) => x.doc_title === 'Sensitive document - see Paperless #42' && x.correspondent === ''), JSON.stringify(shaped.map((x) => x.doc_title)));
const full = shape('full', 'Water bill acct 1234567890 ref 123456', 'Water Utility 98765432100');
check('BS-2 egress class full -> title and sender kept, 7+ digit runs masked to the last 4 (length preserved), shorter runs untouched', full.doc_title === 'Water bill acct xxxxxx7890 ref 123456' && full.correspondent === 'Water Utility xxxxxxx2100' && Object.keys(full).join(',') === 'event_id,doc_id,obligation_type,due_date,amount,correspondent,doc_title,status,created_at,processed_at', JSON.stringify(full));


// ---------- SMS Processor – what the optional recall audit sends ----------
const NANO_SMS = code('P12_SMS_Processor', 'Build Nano Request');
const smsRow = { row_status: 'pending', layer1_reason: 'kept', qwen_ok: true, qwen_ob: { has_obligation: false }, anchor_weekday: 'Monday', anchor_date: '2026-01-05', sender: '+15550001111', body_clean: 'SYNTHETIC: your account 12345678 is past due' };
const smsReq = JSON.parse(runItem(NANO_SMS, smsRow, {}).json._nano_body);
const smsUser = smsReq.messages[1].content;
check('SMS-1 recall audit request carries the raw SMS text, the sender and both prior decisions, unmasked (disclosed trade-off)',
  smsReq.model === 'gpt-5.4-nano' && smsUser.includes('SMS SENDER: +15550001111') && smsUser.includes('RAW SMS TEXT:\nSYNTHETIC: your account 12345678 is past due') && smsUser.includes('PRIOR DECISION 1 (filter): kept') && smsUser.includes('PRIOR DECISION 2 (extraction)'), JSON.stringify(smsUser.slice(0, 160)));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
