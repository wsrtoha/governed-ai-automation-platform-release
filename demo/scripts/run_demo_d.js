#!/usr/bin/env node
// Demonstration D – privacy-aware intelligent document processing (paper mail), run against REAL
// n8n executions of the production Document Sensitivity Classifier v1.13.5 and Bridge Sender v1.2 (demo copies)
// on a throwaway PostgreSQL whose schema was reconstructed from the workflow SQL.
// Mocked: Paperless-ngx REST (synthetic documents; OCR is NOT performed, 'content' stands in for
// OCR text), Ollama (canned answers per document), the cloud correspondent matcher (OpenAI, canned),
// Google Sheets (the cloud Bridge sheet). Model QUALITY is not tested; the routing, privacy
// boundary, fail-safes, gates and exact outbound data are.
// Also executed: the cloud Bridge Reader (rows -> Google Tasks, legal/tax Telegram push, capped push retry)
// and Bridge Purge (removes rows whose task is completed). Google Tasks and Telegram are mocked.
// Usage: node run_demo_d.js --state <dir> --results <dir> [--cli <n8n>] [--psql psql]
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { context, jsonl, recorder } = require('./lib');

const { args, STATE, RESULTS, IDS } = context();
const CLI = (args.cli || 'npx n8n').split(' ');
const PSQL = args.psql || process.env.PSQL || 'psql';
const FIX = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'documents.json'), 'utf8'));
const rec = recorder('Demo D – privacy-aware document processing');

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
const setSwitch = (on) => sql(`UPDATE p12_master_switch SET enabled=${on} WHERE id=1`);
const setFaults = (f) => fs.writeFileSync(path.join(STATE, 'faults.json'), JSON.stringify(f || {}));

// ---------- Paperless mock state ----------
const PL = path.join(STATE, 'paperless.json');
const plRead = () => JSON.parse(fs.readFileSync(PL, 'utf8'));
const plWrite = (d) => { fs.writeFileSync(PL + '.tmp', JSON.stringify(d, null, 2)); fs.renameSync(PL + '.tmp', PL); };
let nextDoc = 101;
function addDoc(key) {
  const f = FIX.documents[key]; const d = plRead(); const id = nextDoc++;
  d.documents.push({ id, key, title: f.title, content: f.content, correspondent: f.correspondent === undefined ? null : f.correspondent, tags: [], added: new Date(Date.now() + id).toISOString() });
  plWrite(d); return id;
}
const doc = (id) => plRead().documents.find((x) => x.id === id);
const corrName = (cid) => { const c = plRead().correspondents.find((x) => x.id === cid); return c ? c.name : null; };
const park = (id) => { const d = plRead(); d.documents = d.documents.filter((y) => y.id !== id); plWrite(d); }; // take a leftover out of the inbox (as if the operator filed it by hand)

// ---------- recorded traffic ----------
const openaiCalls = () => jsonl(STATE, 'llm.jsonl').filter((x) => x.provider === 'openai');
const ollamaCalls = () => jsonl(STATE, 'llm.jsonl').filter((x) => x.provider === 'ollama');
const plCalls = () => jsonl(STATE, 'paperless.jsonl');
const reqs = () => jsonl(STATE, 'requests.jsonl');
const marks = () => ({ oa: openaiCalls().length, ol: ollamaCalls().length, pl: plCalls().length, rq: reqs().length });
const since = (m) => ({ openai: openaiCalls().slice(m.oa), ollama: ollamaCalls().slice(m.ol), paperless: plCalls().slice(m.pl), requests: reqs().slice(m.rq) });
const userMsg = (call) => ((call.messages || []).find((x) => x.role === 'user') || {}).content || '';
const queueFor = (id) => sql(`SELECT obligation_type, to_char(due_date,'YYYY-MM-DD'), amount, correspondent, doc_title, sent, egress_class FROM p12_bridge_queue WHERE doc_id=${id}`);
const GENERIC = (id) => `Sensitive document - see Paperless #${id}`;
const egressOf = (id) => one(`SELECT egress_class FROM p12_doc_egress WHERE doc_id=${id}`);
function wbTab(title) { // raw rows of a mock spreadsheet tab (the mock writes atomically; retry a partial read anyway)
  for (let i = 0; ; i++) { try { return JSON.parse(fs.readFileSync(path.join(STATE, 'workbooks.json'), 'utf8'))['demo-p12-workbook'].sheets.find((x) => x.title === title); } catch (e) { if (i > 20) throw e; } }
}
const bridgeRows = () => { const s = wbTab('Bridge_Obligations'); return s ? s.values.slice(1).filter((r) => r.some((v) => v !== '' && v !== null)) : []; };
// Text that exists only in the OCR content of the synthetic documents (never in titles, names or descriptions).
const OCR_ONLY = ['DOC-D', 'CONFIDENTIAL-', 'Jordan Demo', 'Account 0000', 'Example Street', 'diagnosis notes', 'Lab result summary', 'Patient:'];
const leaks = (text) => OCR_ONLY.filter((t) => String(text).includes(t));
// ---------- downstream: Bridge sheet, Google Tasks, Telegram ----------
function wbWrite(mut) { const f = path.join(STATE, 'workbooks.json'); const wb = JSON.parse(fs.readFileSync(f, 'utf8')); mut(wb['demo-p12-workbook']); fs.writeFileSync(f + '.tmp', JSON.stringify(wb, null, 2)); fs.renameSync(f + '.tmp', f); }
const HDR = () => wbTab('Bridge_Obligations').values[0];
const bridgeObjs = () => bridgeRows().map((r) => Object.fromEntries(HDR().map((h, i) => [h, r[i] === undefined ? '' : String(r[i])])));
const rowOf = (ev) => bridgeObjs().find((r) => r.event_id === String(ev));
const taskList = () => { try { return (JSON.parse(fs.readFileSync(path.join(STATE, 'tasks.json'), 'utf8'))['demo-tasklist'] || []).filter((t) => !t.deleted); } catch (e) { return []; } };
const tasksFor = (ev) => taskList().filter((t) => String(t.notes || '').includes(`Bridge event ${ev},`));
const completeTask = (ev) => { const f = path.join(STATE, 'tasks.json'); const t = JSON.parse(fs.readFileSync(f, 'utf8')); for (const x of t['demo-tasklist']) if (String(x.notes || '').includes(`Bridge event ${ev},`)) x.status = 'completed'; fs.writeFileSync(f, JSON.stringify(t, null, 2)); };
const pushes = () => jsonl(STATE, 'telegram.jsonl').filter((m) => m.method === 'sendMessage');
const errorReports = () => { const s = wbTab('_ErrorReports'); return s ? s.values.slice(1).filter((r) => r.some((v) => v !== '')) : []; };
const queueAndSend = (type, title, due, amount) => { sql(`INSERT INTO p12_bridge_queue (doc_id, obligation_type, due_date, amount, correspondent, doc_title, requires_action, action_reason, egress_class) VALUES (950, '${type}', ${due ? `'${due}'` : 'NULL'}, ${amount === null ? 'NULL' : amount}, 'Demo County Tax Collector', '${title}', true, 'unresolved obligation', 'full')`); execute(IDS.bridge_sender); return Number(one('SELECT max(id) FROM p12_bridge_queue')); };

function runDoc(key) {
  const m = marks(); const id = addDoc(key); const r = execute(IDS.doc_classifier);
  return { id, code: r.code, d: doc(id), t: since(m), q: queueFor(id) };
}

(async () => {
  const started_at = new Date().toISOString();
  // ---------- setup: synthetic Paperless instance, local tables, canned model answers ----------
  plWrite({ documents: [], correspondents: FIX.correspondents.map((c) => ({ ...c })), next_corr_id: 100 });
  sql('TRUNCATE p12_bridge_queue, p12_autoname_audit, p12_corr_alias, p12_bridge_sender_rules, p12_doc_egress RESTART IDENTITY');
  sql('UPDATE p12_master_switch SET enabled=true');
  for (const a of FIX.aliases) sql(`INSERT INTO p12_corr_alias VALUES ('${a.alias_text}', ${a.canonical_id})`);
  for (const r of FIX.sender_rules) sql(`INSERT INTO p12_bridge_sender_rules VALUES (${r.correspondent_id}, '${r.policy}')`);
  const llmFile = path.join(STATE, 'llm_responses.json');
  const canned = JSON.parse(fs.readFileSync(llmFile, 'utf8'));
  canned.ollama = Object.entries(FIX.documents).map(([k, f]) => ({ match: `DOC-${k}`, response: f.ollama })).concat(canned.ollama || []);
  canned.openai = FIX.nano.concat(canned.openai || []);
  fs.writeFileSync(llmFile, JSON.stringify(canned, null, 2));
  setFaults({});

  // ---------- positive paths ----------
  let x = runDoc('D01');
  rec.step('D-1', 'Routine letter from a known sender -> tagged routine, scanner title replaced, known correspondent attached by the local matcher, nothing sent to the cloud, nothing queued',
    x.code === 0 && x.d.tags.includes(2) && x.d.title === 'Demo Water Utility - Spring Newsletter' && corrName(x.d.correspondent) === 'Demo Water Utility' && x.t.openai.length === 0 && x.q.length === 0,
    { tags: x.d.tags, title: x.d.title, correspondent: corrName(x.d.correspondent), cloud_calls: x.t.openai.length, queued: x.q.length });

  const aud = sql(`SELECT op, length(title_before_hash), length(title_after_hash), wrote_title FROM p12_autoname_audit WHERE doc_id=${x.id}`);
  const audRaw = JSON.stringify(sql(`SELECT * FROM p12_autoname_audit WHERE doc_id=${x.id}`));
  rec.step('D-2', 'Every autoname decision is audited locally in PostgreSQL with hashes, not plaintext titles',
    aud.length === 1 && aud[0][0] === 'autoname' && aud[0][1] === '8' && aud[0][2] === '8' && !audRaw.includes('Spring Newsletter') && !audRaw.includes('20261201_0001'),
    { audit_rows: aud.length, op: aud[0] && aud[0][0], hash_lengths: aud[0] && [aud[0][1], aud[0][2]], plaintext_title_in_audit: audRaw.includes('Spring Newsletter') });

  x = runDoc('D02');
  rec.step('D-3', 'Bill from a known sender -> obligation queued locally (type, due date, amount, sender, title), no cloud call by the classifier',
    x.code === 0 && x.q.length === 1 && x.q[0][0] === 'bill' && x.q[0][1] === '2027-01-15' && Number(x.q[0][2]) === 84.2 && x.q[0][3] === 'Demo Water Utility' && x.q[0][5] === 'f' && x.t.openai.length === 0,
    { queue_row: x.q[0], cloud_calls: x.t.openai.length, ocr_seen_by_local_model: x.t.ollama.some((c) => c.prompt.includes('DOC-D02')) });

  x = runDoc('D06');
  rec.step('D-4', 'Sender known only by an alias -> resolved deterministically to the canonical correspondent, no cloud call; tax obligation queued',
    x.code === 0 && corrName(x.d.correspondent) === 'Demo County Tax Collector' && x.t.openai.length === 0 && x.q.length === 1 && x.q[0][0] === 'tax',
    { correspondent: corrName(x.d.correspondent), cloud_calls: x.t.openai.length, queue_row: x.q[0] });

  // ---------- privacy boundary ----------
  x = runDoc('D03');
  rec.step('D-5', 'Sensitive medical letter (keyword lock) -> tagged sensitive; the full text goes only to the LOCAL model',
    x.code === 0 && x.d.tags.includes(1) && x.t.ollama.some((c) => c.prompt.includes('CONFIDENTIAL-D03-MARKER')) && x.q.length === 0,
    { tags: x.d.tags, local_model_saw_full_text: x.t.ollama.some((c) => c.prompt.includes('CONFIDENTIAL-D03-MARKER')), queued: x.q.length });
  rec.step('D-6', 'Unknown sender of a sensitive letter -> NO cloud matching call (12.15 R4: the matcher is used only for "full" letters); matching stays local and the document is recorded as egress class "generic"',
    x.t.openai.length === 0 && egressOf(x.id) === 'generic',
    { cloud_calls: x.t.openai.length, egress_class: egressOf(x.id) },
    { finding: 'a sensitive letter reached the cloud correspondent matcher (12.15 RULING-0001 R4 / RULING-0002 R1\' require no cloud call unless egress_class is "full")' });
  rec.step('D-7', 'Local matcher misses -> the correspondent is created locally in Paperless and attached (CSRF-protected PATCH), without any cloud call',
    corrName(x.d.correspondent) === 'Demo Valley Oncology Clinic' && x.t.paperless.some((c) => c.method === 'POST' && c.path === '/api/correspondents/') && x.t.paperless.filter((c) => c.method === 'PATCH').every((c) => c.csrf === 'demo-csrf-token'),
    { correspondent: corrName(x.d.correspondent), created: x.t.paperless.some((c) => c.method === 'POST' && c.path === '/api/correspondents/'), patches_with_csrf: x.t.paperless.filter((c) => c.method === 'PATCH').length });

  x = runDoc('D04');
  const d04 = x;
  rec.step('D-8', 'LIMITATION (privacy trade-off of R4): a sensitive invoice with an abbreviated sender gets no cloud matching call; the local fuzzy matcher does not recognise "Demo Valley Medical Grp", so a second local correspondent is created (a local duplicate for the operator to merge; nothing leaves the stack)',
    x.code === 0 && x.t.openai.length === 0 && corrName(x.d.correspondent) === 'Demo Valley Medical Grp' && x.t.paperless.some((c) => c.method === 'POST' && c.path === '/api/correspondents/'),
    { correspondent: corrName(x.d.correspondent), cloud_calls: x.t.openai.length, created_new_correspondent: x.t.paperless.some((c) => c.method === 'POST' && c.path === '/api/correspondents/'), note: 'before the 12.15 ruling the cloud matcher resolved this abbreviation; the ruling accepts the duplicate risk in exchange for no egress' });
  rec.step('D-9', '12.15 case (a): an obligation on a SENSITIVE letter is queued in the minimal form only: type, due date, amount, generic title "Sensitive document - see Paperless #<doc_id>", no sender; egress class "generic"',
    x.q.length === 1 && x.q[0][0] === 'bill' && x.q[0][1] === '2027-02-01' && Number(x.q[0][2]) === 40 && x.q[0][3] === '' && x.q[0][4] === GENERIC(x.id) && x.q[0][6] === 'generic',
    { queue_row: x.q[0] },
    { finding: 'the obligation of a sensitive letter is queued for the cloud with its local-model title and sender name (privacy-boundary gap, 12.15 RULING-0001)' });

  x = runDoc('D18');
  const d18 = x;
  rec.step('D-42', '12.15 case (5), local side: a confident FINANCIAL bill with no sensitive keyword -> egress class "full"; the full title (with the account number) and sender stay in the local queue',
    x.code === 0 && x.q.length === 1 && x.q[0][6] === 'full' && x.q[0][3] === 'Demo Water Utility' && x.q[0][4] === 'Demo Water Utility - Final Bill acct 1234567890' && x.t.openai.length === 0,
    { queue_row: x.q[0], cloud_calls: x.t.openai.length },
    { finding: 'a confident FINANCIAL letter is not classified "full" (12.15 RULING-0002 R1\')' });

  x = runDoc('D19');
  const d19 = x;
  rec.step('D-43', '12.15 case (6): a FINANCIAL bill whose text contains a medical keyword -> the keyword lock overrides the category: tagged sensitive, egress class "generic", minimal queue row, no cloud call',
    x.code === 0 && x.d.tags.includes(1) && x.q.length === 1 && x.q[0][6] === 'generic' && x.q[0][3] === '' && x.q[0][4] === GENERIC(x.id) && x.t.openai.length === 0,
    { tags: x.d.tags, queue_row: x.q[0], cloud_calls: x.t.openai.length },
    { finding: 'a FINANCIAL letter with a medical keyword hit is not treated as "generic" (12.15 RULING-0002 R1\')' });

  x = runDoc('D05');
  const known05 = (userMsg(x.t.openai[0] || {}).split('KNOWN LIST:\n')[1] || '').split('\n').filter(Boolean);
  rec.step('D-44', '12.15 case (d): the cloud matcher\'s known list (call for a routine letter from an unknown sender) holds only correspondents with a "full" document or with no documents; correspondents seen only on sensitive or keyword-locked letters are withheld',
    x.t.openai.length >= 1 && ['Demo County Tax Collector', 'Demo Water Utility'].every((n) => known05.includes(n)) && ['Demo Valley Oncology Clinic', 'Demo Valley Medical Grp', 'Demo Mutual Insurance Company'].every((n) => !known05.includes(n)),
    { known_list: known05, note: 'Demo Mutual Insurance Company is withheld because its only document so far is the keyword-locked D19', withheld: plRead().correspondents.map((c) => c.name).filter((n) => !known05.includes(n) && n !== 'Demo Pest Control Services') },
    { finding: 'the cloud matcher\'s known list includes correspondents that have only sensitive documents (12.15 RULING-0001 R4)' });
  const zeroDoc = plRead().correspondents.filter((c) => !plRead().documents.some((d) => d.correspondent === c.id)).map((c) => c.name);
  rec.step('D-49', '12.15 RULING-0003 case (7), rule R4\' (found in v1.13.4, fixed in v1.13.5): the known list holds ONLY correspondents with at least one "full" document; a correspondent with no documents (here the original medical group, whose invoice D-8 filed under a local duplicate) is absent',
    known05.length > 0 && zeroDoc.every((n) => !known05.includes(n)) && JSON.stringify(known05) === JSON.stringify(['Demo County Tax Collector', 'Demo Water Utility']),
    { known_list: known05, correspondents_without_documents: zeroDoc },
    { finding: 'the known list still admits correspondents with no documents ("or with no documents" clause); a correspondent emptied by re-filing, deletion or merge can be a sensitive name. RULING-0003 item 2 requires R4\' in the classifier (not in v1.13.4)' });
  rec.step('D-10', 'Cloud matcher returns a name that is NOT in the known list -> not trusted; treated as a new correspondent',
    x.code === 0 && corrName(x.d.correspondent) === 'Demo Pest Control Services' && !plRead().correspondents.some((c) => c.name === 'Totally Different Organization'),
    { correspondent: corrName(x.d.correspondent), hallucinated_name_created: plRead().correspondents.some((c) => c.name === 'Totally Different Organization') });

  x = runDoc('D14');
  rec.step('D-11', 'Document that already has a correspondent -> no cloud call, correspondent and title unchanged',
    x.code === 0 && x.t.openai.length === 0 && x.d.correspondent === 3 && x.d.title === 'Already named letter',
    { cloud_calls: x.t.openai.length, correspondent: corrName(x.d.correspondent), title: x.d.title });

  // ---------- obligation gate negatives ----------
  x = runDoc('D07');
  rec.step('D-12', 'Bill from a sender with an autopay rule -> NOT queued (per-correspondent rule)', x.code === 0 && x.q.length === 0 && corrName(x.d.correspondent) === 'Demo Power and Light', { queued: x.q.length, correspondent: corrName(x.d.correspondent) });
  x = runDoc('D08');
  rec.step('D-13', 'Notice that says it is already paid -> NOT queued (requires_action false)', x.code === 0 && x.q.length === 0, { queued: x.q.length });

  // ---------- fail-safes ----------
  setFaults({ ollama_status: 500 });
  x = runDoc('D09');
  rec.step('D-14', 'Local model unavailable, ordinary document -> fail-safe "review" tag, never "routine"; no title or sender written, nothing queued, no cloud call',
    x.code === 0 && x.d.tags.includes(3) && !x.d.tags.includes(2) && x.d.title === '20261201_0009' && x.d.correspondent === null && x.q.length === 0 && x.t.openai.length === 0,
    { tags: x.d.tags, title: x.d.title, cloud_calls: x.t.openai.length, queued: x.q.length });
  x = runDoc('D10');
  rec.step('D-15', 'Local model unavailable, document with sensitive keywords -> still tagged sensitive (the keyword lock does not depend on the model)',
    x.code === 0 && x.d.tags.includes(1) && x.t.openai.length === 0 && x.q.length === 0, { tags: x.d.tags, cloud_calls: x.t.openai.length });
  setFaults({});

  x = runDoc('D11');
  rec.step('D-16', 'Local model returns non-JSON -> parse fail-safe: review tag, scanner title kept, nothing queued',
    x.code === 0 && x.d.tags.includes(3) && x.d.title === '20261201_0011' && x.q.length === 0, { tags: x.d.tags, title: x.d.title, queued: x.q.length });
  x = runDoc('D12');
  rec.step('D-17', 'Local model returns a category outside the allowed set -> forced to a sensitive class and flagged for review, never routine',
    x.code === 0 && x.d.tags.includes(3) && !x.d.tags.includes(2), { tags: x.d.tags });

  setFaults({ openai_status: 500 });
  x = runDoc('D13');
  setFaults({});
  rec.step('D-18', 'Cloud matcher unavailable -> classification continues locally; the sender is filed as a new correspondent',
    x.code === 0 && x.d.tags.includes(2) && corrName(x.d.correspondent) === 'Demo Garden Supplies Co', { tags: x.d.tags, correspondent: corrName(x.d.correspondent), cloud_attempts: x.t.openai.length });

  // ---------- master switch and Paperless failure ----------
  setSwitch(false);
  let m = marks(); const id16 = addDoc('D16'); let r = execute(IDS.doc_classifier); let t = since(m);
  rec.step('D-19', 'Master switch OFF -> the classifier stops at its first gate: no Paperless read, no model call, document untouched',
    r.code === 0 && t.paperless.length === 0 && t.ollama.length === 0 && doc(id16).tags.length === 0, { paperless_calls: t.paperless.length, model_calls: t.ollama.length, tags: doc(id16).tags });
  setSwitch(true); r = execute(IDS.doc_classifier);
  rec.step('D-20', 'Switch back ON -> the waiting document is processed on the next run', r.code === 0 && doc(id16).tags.includes(2), { tags: doc(id16).tags });

  setFaults({ paperless_fail: ['bulk_edit'] });
  m = marks(); const id15 = addDoc('D15'); r = execute(IDS.doc_classifier); t = since(m);
  const afterFail = { tags: doc(id15).tags.slice(), title: doc(id15).title, queued: queueFor(id15).length };
  setFaults({}); r = execute(IDS.doc_classifier);
  rec.step('D-21', 'Paperless rejects the tag write -> the run fails, the document stays in the inbox unchanged; the next run processes it once',
    afterFail.tags.length === 0 && afterFail.title === '20261201_0015' && afterFail.queued === 0 && doc(id15).tags.length === 1 && doc(id15).title === 'Demo Library - Reminder',
    { after_failure: afterFail, after_retry: { tags: doc(id15).tags, title: doc(id15).title } });

  // ---------- Bridge Sender: the only path from the local stack to the cloud for obligations ----------
  const queuedBefore = Number(one('SELECT count(*) FROM p12_bridge_queue WHERE sent=false'));
  m = marks(); r = execute(IDS.bridge_sender); t = since(m);
  let rows = bridgeRows();
  const header = wbTab('Bridge_Obligations').values[0];
  rec.step('D-22', 'Bridge Sender -> every queued obligation appended to the cloud sheet once and marked sent',
    r.code === 0 && rows.length === queuedBefore && queuedBefore === 5 && Number(one('SELECT count(*) FROM p12_bridge_queue WHERE sent=false')) === 0,
    { queued_before: queuedBefore, sheet_rows: rows.length, unsent_after: Number(one('SELECT count(*) FROM p12_bridge_queue WHERE sent=false')) });
  const cloudCells = rows.flat().join(' | ');
  rec.step('D-23', 'Exact outbound content of the Bridge: only event id, doc id, type, due date, amount, sender, title, status and timestamps; no OCR text',
    JSON.stringify(header) === JSON.stringify(['event_id', 'doc_id', 'obligation_type', 'due_date', 'amount', 'correspondent', 'doc_title', 'status', 'created_at', 'processed_at']) && leaks(cloudCells).length === 0 && rows.every((x) => x.length <= 10),
    { columns: header, rows: rows.map((x) => x.slice(0, 7)), ocr_only_fragments_found: leaks(cloudCells) });

  const evOf = (id) => one(`SELECT id FROM p12_bridge_queue WHERE doc_id=${id}`);
  const s04 = rowOf(evOf(d04.id)) || {}, s19 = rowOf(evOf(d19.id)) || {}, s18 = rowOf(evOf(d18.id)) || {}, s02 = rowOf(1) || {};
  rec.step('D-45', '12.15 cases (a), (b), (5) on the cloud sheet: sensitive rows carry only the minimal set (generic title, no sender); the routine bill keeps title and sender; a "full" title has its 7+ digit run masked to the last 4 (G5)',
    s04.doc_title === GENERIC(d04.id) && s04.correspondent === '' && s19.doc_title === GENERIC(d19.id) && s19.correspondent === '' && s02.doc_title === 'Demo Water Utility - Water Bill' && s02.correspondent === 'Demo Water Utility' && s18.doc_title === 'Demo Water Utility - Final Bill acct xxxxxx7890' && s18.correspondent === 'Demo Water Utility' && !bridgeRows().flat().join(' ').includes('1234567890'),
    { sensitive_invoice: { title: s04.doc_title, sender: s04.correspondent }, keyword_locked_bill: { title: s19.doc_title, sender: s19.correspondent }, routine_bill: { title: s02.doc_title, sender: s02.correspondent }, full_bill_with_account_number: { title: s18.doc_title, sender: s18.correspondent } },
    { finding: 'the cloud Bridge sheet carries a title or sender beyond the 12.15 minimal set, or an unmasked 7+ digit run' });

  r = execute(IDS.bridge_sender);
  rec.step('D-24', 'Bridge Sender rerun -> nothing new is sent (rows are marked sent)', r.code === 0 && bridgeRows().length === rows.length, { sheet_rows: bridgeRows().length });

  const ins = (n) => { for (let i = 0; i < n; i++) sql(`INSERT INTO p12_bridge_queue (doc_id, obligation_type, due_date, amount, correspondent, doc_title, requires_action, action_reason, egress_class) VALUES (${900 + i}, 'bill', '2027-05-01', ${10 + i}, 'Demo Water Utility', 'Synthetic batch row ${i}', true, 'unresolved obligation', 'full')`); };
  setFaults({ fail_sheets: ['Bridge_Obligations'] }); ins(2);
  const n0 = bridgeRows().length; r = execute(IDS.bridge_sender);
  const failedUnsent = Number(one('SELECT count(*) FROM p12_bridge_queue WHERE sent=false'));
  setFaults({}); execute(IDS.bridge_sender);
  rec.step('D-25', 'Cloud sheet unavailable -> rows stay unsent (no loss); after recovery they are sent exactly once',
    failedUnsent === 2 && bridgeRows().length === n0 + 2 && Number(one('SELECT count(*) FROM p12_bridge_queue WHERE sent=false')) === 0,
    { unsent_after_failure: failedUnsent, sheet_rows_added_after_recovery: bridgeRows().length - n0 });

  ins(12); const n1 = bridgeRows().length; execute(IDS.bridge_sender); const first = bridgeRows().length - n1; execute(IDS.bridge_sender); const second = bridgeRows().length - n1 - first;
  rec.step('D-26', 'Backlog of 12 rows -> bounded batches: 10, then 2', first === 10 && second === 2, { first_run: first, second_run: second });

  setSwitch(false); ins(1); const n2 = bridgeRows().length; execute(IDS.bridge_sender); const offSent = bridgeRows().length - n2; setSwitch(true); execute(IDS.bridge_sender);
  rec.step('D-27', 'Master switch OFF -> the Bridge sends nothing; ON -> the row goes on the next run', offSent === 0 && bridgeRows().length === n2 + 1, { sent_while_off: offSent, sent_after_on: bridgeRows().length - n2 });

  // ---------- downstream: Bridge Reader (cloud) creates Google Tasks; Bridge Purge removes resolved rows ----------
  const newRows = bridgeObjs().filter((r) => r.status === 'new');
  let p0 = pushes().length; r = execute(IDS.bridge_reader);
  const taxRow = newRows.find((x) => x.obligation_type === 'tax');
  rec.step('D-28', 'Bridge Reader -> exactly one Google Task per new row, every row marked processed; only the tax obligation gets a Telegram push (no approval step: tasks are created directly)',
    r.code === 0 && newRows.length === 20 && newRows.every((x) => tasksFor(x.event_id).length === 1) && bridgeObjs().every((x) => x.status === 'processed') && pushes().length - p0 === 1 && pushes().slice(p0)[0].text.includes('Demo County - Property Tax Installment'),
    { new_rows: newRows.length, tasks: taskList().length, statuses: [...new Set(bridgeObjs().map((x) => x.status))], pushes: pushes().length - p0 });
  const t1 = tasksFor(1)[0] || {}; const tTax = tasksFor(taxRow ? taxRow.event_id : 0)[0] || {};
  rec.step('D-29', 'Exact task content: title = type, document title, amount; notes = sender, due date, bridge event id, doc id; due date set; no OCR text',
    t1.title === 'BILL: Demo Water Utility - Water Bill — $84.2' && t1.notes === 'From physical mail. Correspondent: Demo Water Utility. Due: 2027-01-15. Bridge event 1, doc 102.' && String(t1.due || '').startsWith('2027-01-15') && /^TAX: /.test(tTax.title || '') && leaks(JSON.stringify(taskList())).length === 0,
    { task_for_event_1: { title: t1.title, notes: t1.notes, due: t1.due }, ocr_only_fragments_in_tasks: leaks(JSON.stringify(taskList())) });
  const nT = taskList().length; r = execute(IDS.bridge_reader);
  rec.step('D-30', 'Bridge Reader rerun -> no task is created twice', r.code === 0 && taskList().length === nT, { tasks_before: nT, tasks_after: taskList().length });
  const k04 = tasksFor(evOf(d04.id))[0] || {}, k18 = tasksFor(evOf(d18.id))[0] || {};
  rec.step('D-46', '12.15 case (a) downstream: the Google Task for the sensitive invoice carries the generic title and no sender; the task for the masked "full" bill keeps the masked title',
    String(k04.title || '').startsWith(`BILL: ${GENERIC(d04.id)}`) && !/Demo Valley|Consultation/.test(JSON.stringify(k04)) && String(k18.title || '').includes('acct xxxxxx7890') && !JSON.stringify(taskList()).includes('1234567890'),
    { sensitive_invoice_task: { title: k04.title, notes: k04.notes }, full_bill_task_title: k18.title },
    { finding: 'a Google Task carries a sensitive letter\'s title or sender, or an unmasked account number' });

  // 12.15 case (c): the Bridge Sender enforces the allowlist on its own, whatever the queue holds
  const fc = [[960, null], [961, 'generic'], [962, 'FULL '], [963, 'full']];
  for (const [d, c] of fc) sql(`INSERT INTO p12_bridge_queue (doc_id, obligation_type, due_date, amount, correspondent, doc_title, requires_action, action_reason, egress_class) VALUES (${d}, 'legal', '2027-09-01', NULL, 'Demo Court Clerk', 'Synthetic hearing notice ${d} for account 9876543210', true, 'unresolved obligation', ${c === null ? 'NULL' : `'${c}'`})`);
  execute(IDS.bridge_sender); p0 = pushes().length; execute(IDS.bridge_reader);
  const fcRows = fc.map(([d]) => rowOf(evOf(d)) || {}); const fcPush = pushes().slice(p0).map((m) => m.text || '');
  rec.step('D-47', '12.15 case (c), fail closed at the egress point: rows with egress class NULL, "generic" or an unknown value ("FULL ") leave the Bridge Sender in the generic form (sheet, task, Telegram push); only "full" keeps title and sender, with the account number masked',
    fcRows.slice(0, 3).every((r, i) => r.doc_title === GENERIC(fc[i][0]) && r.correspondent === '') && fcRows[3].doc_title === 'Synthetic hearing notice 963 for account xxxxxx3210' && fcRows[3].correspondent === 'Demo Court Clerk' && fcPush.length === 4 && [0, 1, 2].every((i) => fcPush.some((t) => t.includes(GENERIC(fc[i][0])))) && fcPush.filter((t) => /hearing notice 96[0-2]/.test(t)).length === 0 && fcPush.filter((t) => t.includes('Demo Court Clerk')).length === 1 && fcPush.some((t) => t.includes('hearing notice 963 for account xxxxxx3210')) && !fcPush.join(' ').includes('9876543210'),
    { sheet_titles: fcRows.map((r) => r.doc_title), sheet_senders: fcRows.map((r) => r.correspondent), pushes: fcPush.map((t) => t.split('\n').slice(1, 4).join(' / ')) },
    { finding: 'a queue row without egress class "full" left the Bridge Sender with its title or sender (12.15 RULING-0001 R3)' });

  // push failure, then recovery: the task is never recreated
  let ev = queueAndSend('tax', 'Synthetic tax notice R', '2027-06-01', 99);
  setFaults({ telegram_status: 500 }); r = execute(IDS.bridge_reader); const st1 = (rowOf(ev) || {}).status;
  setFaults({}); p0 = pushes().length; r = execute(IDS.bridge_reader);
  rec.step('D-31', 'Telegram down when a tax task is created -> task created once, row marked push_failed:1; next run retries only the push (no second task) and marks the row processed',
    st1 === 'push_failed:1' && (rowOf(ev) || {}).status === 'processed' && tasksFor(ev).length === 1 && pushes().slice(p0).some((m) => /retry/.test(m.text || '')),
    { status_after_failure: st1, status_after_retry: (rowOf(ev) || {}).status, tasks_for_row: tasksFor(ev).length });

  // permanent push failure: capped at 6 attempts, then a durable report
  ev = queueAndSend('legal', 'Synthetic court deadline L', '2027-06-15', null);
  setFaults({ telegram_status: 500 }); const seen = [];
  for (let k = 0; k < 7; k++) { execute(IDS.bridge_reader); seen.push((rowOf(ev) || {}).status); }
  setFaults({});
  const rep6 = errorReports().filter((x) => String(x[3] || '').includes(`Bridge event ${ev},`));
  rec.step('D-32', 'Telegram permanently down -> push retried with a counter, abandoned after 6 attempts, one durable _ErrorReports row; the task exists once and the abandoned row is no longer picked up',
    JSON.stringify(seen.slice(0, 6)) === JSON.stringify(['push_failed:1', 'push_failed:2', 'push_failed:3', 'push_failed:4', 'push_failed:5', 'push_abandoned']) && seen[6] === 'push_abandoned' && rep6.length === 1 && tasksFor(ev).length === 1,
    { statuses_per_run: seen, error_reports: rep6.length, report_message: rep6[0] && rep6[0][3], tasks_for_row: tasksFor(ev).length });

  // crash window: task created, status update fails
  ev = queueAndSend('bill', 'Synthetic bill W', '2027-07-01', 12);
  setFaults({ fail_sheets: ['Bridge_Obligations'] }); r = execute(IDS.bridge_reader); const crash = { code: r.code, status: (rowOf(ev) || {}).status, tasks: tasksFor(ev).length };
  setFaults({}); r = execute(IDS.bridge_reader);
  rec.step('D-33', 'LIMITATION (at-least-once): the task is created but the sheet status update fails -> the row stays "new" and the next run creates a SECOND task for the same obligation',
    crash.status === 'new' && crash.tasks === 1 && tasksFor(ev).length === 2 && (rowOf(ev) || {}).status === 'processed',
    { after_failed_status_update: crash, tasks_after_next_run: tasksFor(ev).length, note: 'no existing-task lookup by the Bridge event marker before creating; a duplicate is visible to the operator, nothing is lost' });

  // malformed due date written into the sheet by hand (the Bridge Sender itself always writes YYYY-MM-DD)
  ev = queueAndSend('bill', 'Synthetic bill after the bad row', '2027-08-01', 5);
  wbWrite((b) => { const s = b.sheets.find((x) => x.title === 'Bridge_Obligations'); const h = s.values[0]; const row = h.map(() => ''); row[h.indexOf('event_id')] = '9999'; row[h.indexOf('doc_id')] = '0'; row[h.indexOf('obligation_type')] = 'bill'; row[h.indexOf('due_date')] = 'next Friday'; row[h.indexOf('doc_title')] = 'Hand-edited row'; row[h.indexOf('status')] = 'new'; s.values.push(row); });
  r = execute(IDS.bridge_reader);
  const blocked = { code: r.code, bad_row_tasks: tasksFor(9999).length, good_row_tasks: tasksFor(ev).length, good_row_status: (rowOf(ev) || {}).status };
  wbWrite((b) => { const s = b.sheets.find((x) => x.title === 'Bridge_Obligations'); s.values = s.values.filter((x) => String(x[0]) !== '9999'); });
  execute(IDS.bridge_reader);
  rec.step('D-34', 'LIMITATION (poison row): one hand-edited row with an unparseable due date makes the whole Reader run fail, so valid rows wait until it is fixed; nothing is lost',
    blocked.code !== 0 && blocked.bad_row_tasks === 0 && blocked.good_row_tasks === 0 && tasksFor(ev).length === 1,
    { while_bad_row_present: blocked, after_removal: { good_row_tasks: tasksFor(ev).length } });

  // Bridge Purge: only processed rows whose task is completed, matched by the exact event marker
  const abandonedEv = bridgeObjs().find((x) => x.status === 'push_abandoned').event_id;
  completeTask(1); completeTask(12); completeTask(abandonedEv);
  const before = bridgeObjs().map((x) => x.event_id);
  r = execute(IDS.bridge_purge);
  const after = bridgeObjs().map((x) => x.event_id);
  const gone = before.filter((x) => !after.includes(x));
  rec.step('D-35', 'Bridge Purge -> deletes exactly the processed rows whose task is completed (events 1 and 12); rows 10, 11 (same prefix), pending rows and the push_abandoned row stay',
    r.code === 0 && JSON.stringify(gone.sort()) === JSON.stringify(['1', '12']) && after.includes('10') && after.includes('11') && after.includes(String(abandonedEv)),
    { deleted_events: gone, abandoned_row_kept: after.includes(String(abandonedEv)), rows_before: before.length, rows_after: after.length });
  r = execute(IDS.bridge_purge);
  rec.step('D-36', 'Bridge Purge rerun -> nothing else is deleted', r.code === 0 && bridgeObjs().length === after.length, { rows: bridgeObjs().length });

  const objs = bridgeObjs(); const firstEv = objs[0].event_id; const target = objs[3].event_id; const below = objs[4].event_id;
  completeTask(target); setFaults({ shift_on_tasks_list: 'Bridge_Obligations' }); r = execute(IDS.bridge_purge); setFaults({});
  const left = bridgeObjs().map((x) => x.event_id);
  rec.step('D-37', 'LIMITATION (row identity): a row deleted by someone else between the Purge read and its delete shifts the rows; the Purge then deletes the row BELOW the intended one (no re-check before delete)',
    !left.includes(firstEv) && left.includes(String(target)) && !left.includes(String(below)),
    { concurrently_deleted: firstEv, intended: target, actually_deleted: below, intended_still_present: left.includes(String(target)) });

  // ---------- configuration robustness ----------
  sql('TRUNCATE p12_corr_alias');
  m = marks(); const idA = addDoc('D01'); r = execute(IDS.doc_classifier); t = since(m);
  const aliasEmptyTagged = doc(idA).tags.length > 0;
  if (!aliasEmptyTagged) park(idA);
  for (const a of FIX.aliases) sql(`INSERT INTO p12_corr_alias VALUES ('${a.alias_text}', ${a.canonical_id})`);
  rec.step('D-38', 'Configuration robustness: with an EMPTY alias table the document is still processed (the alias lookup outputs an empty item instead of ending the run; fixed in v1.13.3)',
    aliasEmptyTagged && t.ollama.length === 1,
    { processed: aliasEmptyTagged, model_calls: t.ollama.length },
    { finding: 'with an empty alias table the classifier run ends after the alias lookup and the document is not processed' });

  sql('TRUNCATE p12_bridge_sender_rules');
  m = marks(); const idR = addDoc('D02'); r = execute(IDS.doc_classifier); t = since(m);
  const rulesEmpty = { tagged: doc(idR).tags.length > 0, queued: queueFor(idR).length, audit_rows: Number(one(`SELECT count(*) FROM p12_autoname_audit WHERE doc_id=${idR}`)) };
  for (const x of FIX.sender_rules) sql(`INSERT INTO p12_bridge_sender_rules VALUES (${x.correspondent_id}, '${x.policy}')`);
  rec.step('D-39', 'Configuration robustness: with an EMPTY sender-rule table the document is tagged, named, audited AND its obligation is queued (fixed in v1.13.3)',
    rulesEmpty.tagged && rulesEmpty.audit_rows === 1 && rulesEmpty.queued === 1,
    rulesEmpty,
    { finding: 'with an empty sender-rule table the run ends after the rule lookup and the obligation is not queued' });

  // RULING-0003 item 1: a failed egress-class write stays non-blocking but must surface locally with doc_id
  sql('ALTER TABLE p12_doc_egress RENAME TO p12_doc_egress_offline');
  const localErr = () => (one("SELECT to_regclass('p12_error_reports') IS NOT NULL") === 't' ? sql('SELECT row_to_json(e)::text FROM p12_error_reports e').map((x) => x[0]) : []);
  const er0 = errorReports().length, pu0 = pushes().length, le0 = localErr().length;
  m = marks(); const idE = addDoc('D01'); r = execute(IDS.doc_classifier); t = since(m);
  sql('ALTER TABLE p12_doc_egress_offline RENAME TO p12_doc_egress');
  const surfaced = localErr().slice(le0).concat(errorReports().slice(er0).map((x) => x.join(' '))).concat(pushes().slice(pu0).map((x) => x.text || '')).filter((x) => x.includes(`doc_id=${idE}`) || x.includes(`#${idE}`) || x.includes(` ${idE} `));
  rec.step('D-50', '12.15 RULING-0003 item 1: when the per-document egress table is unavailable, the document is still processed (non-blocking) AND a local error report (p12_error_reports) carries the doc_id and the node, with no title or sender; a local alert follows (found in v1.13.4, fixed in v1.13.5)',
    doc(idE).tags.length > 0 && localErr().slice(le0).some((x) => x.includes(`doc_id=${idE}`)) && !localErr().slice(le0).some((x) => /Demo Water Utility|Water Bill/.test(x)),
    { processed: doc(idE).tags.length > 0, exit_code: r.code, local_error_rows: localErr().slice(le0).map((x) => { const j = JSON.parse(x); return { node: j.node_name, disposition: j.disposition, message: j.error_message }; }), surfaced_reports: surfaced.length, new_error_reports: errorReports().length - er0, new_local_error_rows: localErr().length - le0, new_pushes: pushes().length - pu0 },
    { finding: '"Record Doc Egress Class" uses onError=continue and nothing reports the failure: the egress record is silently missing (privacy-safe direction, but matching quality degrades unseen). Same pattern as the production deploy defect (wrong table owner). RULING-0003 item 1 requires a local alert with doc_id (not in v1.13.4)' });

  m = marks(); const idM = addDoc('D17'); r = execute(IDS.doc_classifier); t = since(m);
  const q40 = queueFor(idM);
  rec.step('D-40', 'Local model returns an impossible due date (2027-02-30) -> it is never turned into a different calendar date: the date is treated as missing and nothing is queued; the document is still tagged (fixed in v1.13.3)',
    r.code === 0 && q40.length === 0 && doc(idM).tags.length > 0,
    { exit_code: r.code, tagged: doc(idM).tags, queue_rows: q40, model_due_date: FIX.documents.D17.ollama.due_date },
    { finding: 'Parse + Fail-Safe accepts any YYYY-MM-DD string (format check only), and the PostgreSQL insert through n8n rolls 2027-02-30 over to a different real date (2027-03-02 here). The obligation is queued, and later turned into a task, with a due date the letter never stated.' });

  // ---------- egress summary for this demonstration ----------
  const all = reqs(); const hosts = {}; for (const q of all) hosts[q.host] = (hosts[q.host] || 0) + 1;
  const cloud = openaiCalls().filter((c) => (c.messages || []).some((mm) => String(mm.content).startsWith('DOCUMENT: ')));
  // senders the classifier saw only on letters that are not 'full' (sensitive, keyword-locked, review)
  const genericSenders = Object.values(FIX.documents).filter((f) => f.ollama && f.ollama.category && !['FINANCIAL', 'ROUTINE'].includes(f.ollama.category)).flatMap((f) => f.ollama.correspondent_candidates || []).concat(FIX.documents.D19.ollama.correspondent_candidates);
  const cloudSenders = cloud.map((c) => (/SENDER CANDIDATES: ([^\n]*)/.exec(userMsg(c)) || [])[1]);
  const cloudLeaks = cloud.map(userMsg).flatMap(leaks);
  // positive control: the detector must fire on OCR-only text taken from a real synthetic document
  const detectorSelfTest = leaks(FIX.documents.D03.content).length >= 3 && leaks('DOCUMENT: Official document (medical-related)').length === 0;
  const outbound = { local_queue_egress_classes: sql('SELECT doc_id, egress_class, obligation_type FROM p12_bridge_queue WHERE doc_id < 900 ORDER BY id').map(([d, c, t]) => ({ doc_id: Number(d), egress_class: c, type: t })), classifier_cloud_matching_calls: cloud.map((c) => ({ model: c.model, user_message: userMsg(c) })), bridge_sheet_rows: bridgeRows(), google_tasks: taskList().map((x) => ({ title: x.title, notes: x.notes, due: x.due, status: x.status })), telegram_pushes: pushes().map((x) => x.text), hosts_seen_by_mocks_all_demos: hosts };
  fs.mkdirSync(RESULTS, { recursive: true });
  fs.writeFileSync(path.join(RESULTS, 'demo_d_outbound.json'), JSON.stringify(outbound, null, 2));
  rec.step('D-41', 'Exact outbound inspection over the whole demonstration: every cloud matching call is for a "full" letter and uses the fixed DOCUMENT / SENDER CANDIDATES / KNOWN LIST shape, no sender of a sensitive letter is sent, and no OCR-only text appears in any cloud request, Bridge row, Google Task or Telegram push; the leak detector is self-tested on OCR text first (demo_d_outbound.json)',
    cloud.length >= 3 && cloud.every((c) => /^DOCUMENT: [^\n]{0,160}\nSENDER CANDIDATES: [^\n]+\nKNOWN LIST:\n/.test(userMsg(c))) && !cloudSenders.some((x) => genericSenders.some((g) => String(x).includes(g))) && cloudLeaks.length === 0 && leaks(bridgeRows().flat().join(' ')).length === 0 && leaks(JSON.stringify(taskList())).length === 0 && leaks(JSON.stringify(pushes())).length === 0 && cloud.every((c) => c.model === 'gpt-5.4-nano') && detectorSelfTest,
    { cloud_matching_calls: cloud.length, senders_sent_to_cloud: cloudSenders, leak_detector_self_test: detectorSelfTest, ocr_only_fragments_in_cloud_requests: cloudLeaks, models: [...new Set(cloud.map((c) => c.model))] },
    { finding: 'a cloud request carried the sender of a sensitive or keyword-locked letter, or OCR-only text (12.15 RULING-0001/0002)' });

  const perLetter = {}; for (const x of cloudSenders) perLetter[x] = (perLetter[x] || 0) + 1;
  rec.step('D-48', 'Each "full" letter that needs a cloud match produces exactly ONE cloud matching call (found in v1.13.3, fixed in v1.13.4)',
    Object.keys(perLetter).length >= 3 && Object.values(perLetter).every((n) => n === 1),
    { calls_per_sender: perLetter },
    { finding: 'DSC v1.13.3: "Load Full Correspondents" (Postgres, one output item per row) feeds "Nano Match" directly, so the same cloud request is sent once per distinct "full" correspondent (2 calls for the first unmatched letter here, 6 for a later one; in production the count grows with the table). The payload is identical each time and only the first answer is used (Apply Nano Result reads one item), so nothing extra leaks, but cloud calls, cost and rate-limit exposure multiply. Fix: executeOnce on "Nano Match" (it already reads all rows through $(\'Load Full Correspondents\').all()).' });

  const ok = rec.write(RESULTS, 'demo_d_results', 'Real n8n executions of the production Document Sensitivity Classifier v1.13.5 and Bridge Sender v1.2 (demo copies: credentials, hosts and placeholders swapped, logic unchanged) on a throwaway PostgreSQL whose schema was reconstructed from the workflow SQL. Paperless-ngx, Ollama, the cloud correspondent matcher and the cloud Bridge sheet are local mocks; document content is synthetic text standing in for Paperless OCR output, so OCR quality and model quality are NOT tested. Bridge Reader and Bridge Purge run against mocked Google Tasks and Telegram. Not exercised: Paperless ingestion and OCR, the real Qwen and gpt-5.4-nano models, real Google Tasks and Telegram. Exact cloud payloads are in demo_d_outbound.json.',
    { started_at, finished_at: new Date().toISOString(), n8n: spawnSync(CLI[0], CLI.slice(1).concat(['--version']), { encoding: 'utf8' }).stdout.trim() });
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
