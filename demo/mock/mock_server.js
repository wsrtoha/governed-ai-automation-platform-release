#!/usr/bin/env node
// Mock external APIs for the isolated portfolio demonstrations. Node 20+, no dependencies.
//
// Serves, over HTTPS with a locally generated CA:
//   - Google Sheets API v4 (spreadsheets.get, values get/batchGet/append/update/batchUpdate, clear)
//     backed by an in-memory workbook loaded from a JSON fixture and saved back on every write;
//   - Google OAuth token endpoint (returns a fake access token);
//   - Telegram Bot API sendMessage (recorded, never delivered);
//   - Google Tasks API v1 (task lists' tasks: insert, list, get, patch, delete), backed by <state>/tasks.json;
//   - OpenAI chat/completions and Anthropic messages (canned responses from a fixture; recorded);
//   - Ollama /api/generate over plain HTTP on --ollama-port (canned; recorded);
//   - Paperless-ngx REST subset over plain HTTP on --paperless-port, backed by <state>/paperless.json:
//     documents list/filter, bulk_edit add_tag, document PATCH (CSRF checked), correspondents
//     list/search/create, a CSRF cookie endpoint. Token auth is required. OCR is NOT performed:
//     document 'content' is synthetic text standing in for Paperless OCR output.
// Canned model answers come from <state>/llm_responses.json:
//   { "openai": [ { "match": "<substring of the request>", "response": <object|string> }, … ], "ollama": [ … ] }
// The first rule whose "match" occurs in the request body wins; "match": "" is a default.
// Nothing leaves the machine. Every request is appended to <state>/requests.jsonl.
//
// Fault injection: <state>/faults.json may hold fail_sheets (tab titles), ollama_status (HTTP code),
// openai_status (HTTP code), paperless_fail (path substrings that answer 500), telegram_status (HTTP code
// for sendMessage), tasks_status (HTTP code for task inserts) and shift_on_tasks_list (tab title: when the
// task list is first read, the first data row of that tab is deleted once, simulating a concurrent edit).
// Usage: node mock_server.js --state <dir> [--port 8443] [--cert <dir>] [--ollama-port 11434] [--paperless-port 8000]
'use strict';
const https = require('https');
const fs = require('fs');
const path = require('path');

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? a.concat([[v.slice(2), arr[i + 1]]]) : a), []));
const STATE = path.resolve(args.state || './state');
const PORT = Number(args.port || 8443);
const CERT = path.resolve(args.cert || path.join(__dirname, 'certs'));
fs.mkdirSync(STATE, { recursive: true });

const WB_FILE = path.join(STATE, 'workbooks.json');
const LLM_FILE = path.join(STATE, 'llm_responses.json');
const log = (obj) => fs.appendFileSync(path.join(STATE, 'requests.jsonl'), JSON.stringify({ t: new Date().toISOString(), ...obj }) + '\n');
const record = (file, obj) => fs.appendFileSync(path.join(STATE, file), JSON.stringify({ t: new Date().toISOString(), ...obj }) + '\n');

// ---------- workbook store: { <spreadsheetId>: { sheets: [ { sheetId, title, values: [[...]] } ] } }
function loadWb() { return fs.existsSync(WB_FILE) ? JSON.parse(fs.readFileSync(WB_FILE, 'utf8')) : {}; }
function saveWb(wb) { const tmp = WB_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(wb, null, 2)); fs.renameSync(tmp, WB_FILE); } // atomic for concurrent readers

function colToNum(c) { let n = 0; for (const ch of c.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64); return n; }
function numToCol(n) { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
// Parse "Sheet!A1:C5", "'My Sheet'!A:Z", "Sheet", "A1:B2" -> { title, r1, c1, r2, c2 } (1-based, null = open)
function parseRange(range) {
  let title = null, cells = range;
  const bang = range.lastIndexOf('!');
  if (bang >= 0) { title = range.slice(0, bang); cells = range.slice(bang + 1); }
  else if (!/^[A-Z]*\d*(:[A-Z]*\d*)?$/i.test(range)) { title = range; cells = ''; }
  if (title) title = title.replace(/^'(.*)'$/, '$1').replace(/''/g, "'");
  const m = /^([A-Z]*)(\d*)(?::([A-Z]*)(\d*))?$/i.exec(cells || '') || [];
  return { title, c1: m[1] ? colToNum(m[1]) : 1, r1: m[2] ? Number(m[2]) : 1, c2: m[3] ? colToNum(m[3]) : null, r2: m[4] ? Number(m[4]) : null };
}
function findSheet(book, title) {
  if (!title) return book.sheets[0];
  return book.sheets.find((s) => s.title === title) || null;
}
function readValues(sheet, r) {
  const rows = sheet.values || [];
  const r2 = r.r2 || rows.length, c2 = r.c2 || Math.max(0, ...rows.map((x) => x.length));
  const out = [];
  for (let i = r.r1; i <= r2; i++) { const row = rows[i - 1] || []; out.push(row.slice(r.c1 - 1, c2).map((v) => (v === null || v === undefined ? '' : v))); }
  while (out.length && out[out.length - 1].every((v) => v === '')) out.pop();
  return out.map((row) => { const x = row.slice(); while (x.length && x[x.length - 1] === '') x.pop(); return x; });
}
function writeValues(sheet, r, values) {
  sheet.values = sheet.values || [];
  values.forEach((row, i) => {
    const ri = r.r1 - 1 + i;
    while (sheet.values.length <= ri) sheet.values.push([]);
    row.forEach((v, j) => { const target = sheet.values[ri]; while (target.length < r.c1 - 1 + j) target.push(''); target[r.c1 - 1 + j] = v; });
  });
  const lastCol = r.c1 - 1 + Math.max(0, ...values.map((x) => x.length));
  return `${sheet.title}!${numToCol(r.c1)}${r.r1}:${numToCol(lastCol)}${r.r1 + values.length - 1}`;
}
function a1(sheet, r) { return `'${sheet.title}'!${numToCol(r.c1)}${r.r1}${r.r2 || r.c2 ? ':' + numToCol(r.c2 || r.c1) + (r.r2 || '') : ''}`; }

// ---------- HTTP
function send(res, code, body) { res.writeHead(code, { 'content-type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)); }

// Fault injection for negative tests: <state>/faults.json { "fail_sheets": ["Audit Log", "_DLQ"] }
function faults() { try { return JSON.parse(fs.readFileSync(path.join(STATE, 'faults.json'), 'utf8')); } catch (e) { return {}; } }
function failing(title) {
  try { return (JSON.parse(fs.readFileSync(path.join(STATE, 'faults.json'), 'utf8')).fail_sheets || []).includes(title); } catch (e) { return false; }
}
const FAULT = { error: { code: 503, message: 'Injected fault (demo): the service is unavailable', status: 'UNAVAILABLE' } };

function sheetsApi(req, res, url, body) {
  const wb = loadWb();
  const m = /^\/v4\/spreadsheets\/([^/:]+)(.*)$/.exec(url.pathname);
  if (!m) return send(res, 404, { error: { code: 404, message: 'not mocked' } });
  const id = decodeURIComponent(m[1]); const rest = decodeURIComponent(m[2] || '');
  const book = wb[id];
  if (!book) return send(res, 404, { error: { code: 404, message: `Requested entity was not found: ${id}`, status: 'NOT_FOUND' } });

  if (rest === '' && req.method === 'GET') {
    return send(res, 200, { spreadsheetId: id, properties: { title: book.title || id }, sheets: book.sheets.map((s, i) => ({ properties: { sheetId: s.sheetId, title: s.title, index: i, gridProperties: { rowCount: Math.max(1000, (s.values || []).length), columnCount: 26 } } })) });
  }
  if (rest === ':batchUpdate' && req.method === 'POST') {
    let changed = false;
    for (const rq of body.requests || []) {
      const dd = rq.deleteDimension;
      if (dd && dd.range && dd.range.dimension === 'ROWS') { // Google semantics: 0-based, end exclusive
        const s = book.sheets.find((x) => String(x.sheetId) === String(dd.range.sheetId));
        if (!s) return send(res, 400, { error: { code: 400, message: `No grid with id: ${dd.range.sheetId}` } });
        if (failing(s.title)) return send(res, 503, FAULT);
        s.values.splice(dd.range.startIndex, dd.range.endIndex - dd.range.startIndex); changed = true;
        record('sheet_deletes.jsonl', { title: s.title, startIndex: dd.range.startIndex, endIndex: dd.range.endIndex });
      }
    }
    if (changed) saveWb(wb);
    return send(res, 200, { spreadsheetId: id, replies: (body.requests || []).map(() => ({})) });
  }
  if (rest === '/values:batchGet' && req.method === 'GET') {
    const ranges = url.searchParams.getAll('ranges');
    return send(res, 200, { spreadsheetId: id, valueRanges: ranges.map((rg) => { const r = parseRange(rg); const s = findSheet(book, r.title); return { range: rg, majorDimension: 'ROWS', values: s ? readValues(s, r) : [] }; }) });
  }
  if (rest === '/values:batchUpdate' && req.method === 'POST') {
    const out = [];
    for (const d of body.data || []) { const r = parseRange(d.range); const s = findSheet(book, r.title); if (s && failing(s.title)) return send(res, 503, FAULT); if (!s) return send(res, 400, { error: { code: 400, message: `Unable to parse range: ${d.range}` } }); out.push(writeValues(s, r, d.values || [])); }
    saveWb(wb); return send(res, 200, { spreadsheetId: id, totalUpdatedRows: (body.data || []).reduce((a, d) => a + (d.values || []).length, 0), responses: out.map((u) => ({ updatedRange: u })) });
  }
  const vm = /^\/values\/(.+?)(:append|:clear)?$/.exec(rest);
  if (vm) {
    const r = parseRange(vm[1]); const s = findSheet(book, r.title);
    if (!s) return send(res, 400, { error: { code: 400, message: `Unable to parse range: ${vm[1]}` } });
    if (req.method !== 'GET' && failing(s.title)) return send(res, 503, FAULT);
    if (!vm[2] && req.method === 'GET') return send(res, 200, { range: a1(s, r), majorDimension: 'ROWS', values: readValues(s, r) });
    if (!vm[2] && req.method === 'PUT') { const u = writeValues(s, r, body.values || []); saveWb(wb); return send(res, 200, { spreadsheetId: id, updatedRange: u, updatedRows: (body.values || []).length }); }
    if (vm[2] === ':append') {
      s.values = s.values || [];
      let last = s.values.length; while (last > 0 && (s.values[last - 1] || []).every((v) => v === '' || v === null)) last--;
      const u = writeValues(s, { ...r, r1: last + 1 }, body.values || []); saveWb(wb);
      return send(res, 200, { spreadsheetId: id, tableRange: a1(s, r), updates: { spreadsheetId: id, updatedRange: u, updatedRows: (body.values || []).length } });
    }
    if (vm[2] === ':clear') { s.values = (s.values || []).slice(0, r.r1 - 1); saveWb(wb); return send(res, 200, { spreadsheetId: id, clearedRange: a1(s, r) }); }
  }
  return send(res, 404, { error: { code: 404, message: `not mocked: ${req.method} ${rest}` } });
}

// Google Tasks: { <listId>: [ { id, title, notes, due, status, updated, deleted } ] }
const TASKS_FILE = path.join(STATE, 'tasks.json');
function tasksLoad() { for (let i = 0; i < 5; i++) { try { return fs.existsSync(TASKS_FILE) ? JSON.parse(fs.readFileSync(TASKS_FILE, 'utf8')) : {}; } catch (e) { /* retry */ } } return {}; }
function tasksSave(t) { fs.writeFileSync(TASKS_FILE + '.tmp', JSON.stringify(t, null, 2)); fs.renameSync(TASKS_FILE + '.tmp', TASKS_FILE); }
let taskSeq = 0;
function tasksApi(req, res, url, body) {
  const m = /^\/tasks\/v1\/lists\/([^/]+)\/tasks(?:\/([^/]+))?$/.exec(url.pathname);
  if (!m) return send(res, 404, { error: { code: 404, message: 'not mocked' } });
  const list = decodeURIComponent(m[1]); const t = tasksLoad(); t[list] = t[list] || [];
  record('tasks.jsonl', { method: req.method, list, task: m[2] || null, body: req.method === 'GET' ? null : body, query: url.search });
  if (!m[2] && req.method === 'POST') {
    if (faults().tasks_status) return send(res, Number(faults().tasks_status), { error: { code: Number(faults().tasks_status), message: 'Injected fault (demo)' } });
    const task = { kind: 'tasks#task', id: `demo-task-${Date.now()}-${++taskSeq}`, title: body.title || '', notes: body.notes || '', due: body.due || undefined, status: body.status || 'needsAction', updated: new Date().toISOString() };
    t[list].push(task); tasksSave(t); return send(res, 200, task);
  }
  if (!m[2] && req.method === 'GET') {
    const sh = faults().shift_on_tasks_list;
    if (sh) { const f = faults(); delete f.shift_on_tasks_list; fs.writeFileSync(path.join(STATE, 'faults.json'), JSON.stringify(f)); const wb = loadWb(); for (const b of Object.values(wb)) { const s = (b.sheets || []).find((x) => x.title === sh); if (s && s.values.length > 1) { s.values.splice(1, 1); saveWb(wb); record('sheet_deletes.jsonl', { title: sh, startIndex: 1, endIndex: 2, simulated_concurrent_edit: true }); } } }
    let items = t[list];
    if (url.searchParams.get('showCompleted') === 'false') items = items.filter((x) => x.status !== 'completed');
    if (url.searchParams.get('showDeleted') !== 'true') items = items.filter((x) => !x.deleted);
    return send(res, 200, { kind: 'tasks#tasks', items });
  }
  const task = t[list].find((x) => x.id === m[2]);
  if (!task) return send(res, 404, { error: { code: 404, message: 'Task not found' } });
  if (req.method === 'GET') return send(res, 200, task);
  if (req.method === 'PATCH') { Object.assign(task, body, { updated: new Date().toISOString() }); tasksSave(t); return send(res, 200, task); }
  if (req.method === 'DELETE') { task.deleted = true; tasksSave(t); res.writeHead(204); return res.end(); }
  return send(res, 405, { error: { code: 405, message: 'method not mocked' } });
}

let tgMessageId = 1000;
function llmResponse(kind, rawBody) {
  const canned = fs.existsSync(LLM_FILE) ? JSON.parse(fs.readFileSync(LLM_FILE, 'utf8')) : {};
  const rules = Array.isArray(canned[kind]) ? canned[kind] : (canned[kind] ? [{ match: '', response: canned[kind] }] : []);
  const hit = rules.find((r) => rawBody.includes(r.match || ''));
  return hit ? hit.response : null;
}

const server = https.createServer({ key: fs.readFileSync(path.join(CERT, 'server.key')), cert: fs.readFileSync(path.join(CERT, 'server.crt')) }, (req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const url = new URL(req.url, `https://${req.headers.host}`);
    let body = {}; try { body = raw ? JSON.parse(raw) : {}; } catch (e) { body = { _raw: raw.slice(0, 500) }; }
    const host = (req.headers.host || '').split(':')[0];
    log({ host, method: req.method, path: url.pathname + url.search });
    try {
      if (host === 'oauth2.googleapis.com' || url.pathname === '/token') return send(res, 200, { access_token: 'mock-access-token', expires_in: 3600, token_type: 'Bearer' });
      if (host === 'sheets.googleapis.com' || url.pathname.startsWith('/v4/spreadsheets')) return sheetsApi(req, res, url, body);
      if (host === 'api.telegram.org' || /^\/bot[^/]+\//.test(url.pathname)) {
        const method = url.pathname.split('/').pop();
        record('telegram.jsonl', { method, chat_id: body.chat_id, text: body.text, body });
        if (method === 'sendMessage' && faults().telegram_status) return send(res, Number(faults().telegram_status), { ok: false, error_code: Number(faults().telegram_status), description: 'Injected fault (demo)' });
        if (method === 'getWebhookInfo') return send(res, 200, { ok: true, result: { url: '', pending_update_count: 0 } });
        if (method === 'setWebhook' || method === 'deleteWebhook' || method === 'answerCallbackQuery') return send(res, 200, { ok: true, result: true });
        return send(res, 200, { ok: true, result: { message_id: ++tgMessageId, chat: { id: body.chat_id }, date: Math.floor(Date.now() / 1000), text: body.text } });
      }
      if (url.pathname.startsWith('/tasks/v1/')) return tasksApi(req, res, url, body);
      if (host === 'api.openai.com') {
        record('llm.jsonl', { provider: 'openai', model: body.model, messages: body.messages });
        if (faults().openai_status) return send(res, Number(faults().openai_status), { error: { message: 'Injected fault (demo): model API unavailable' } });
        const c = llmResponse('openai', raw) || { has_obligation: false };
        return send(res, 200, { id: 'mock', object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: typeof c === 'string' ? c : JSON.stringify(c) }, finish_reason: 'stop' }] });
      }
      if (host === 'api.anthropic.com') {
        record('llm.jsonl', { provider: 'anthropic', model: body.model, messages: body.messages });
        const c = llmResponse('anthropic', raw) || { verdicts: [] };
        return send(res, 200, { id: 'mock', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: typeof c === 'string' ? c : JSON.stringify(c) }], stop_reason: 'end_turn' });
      }
      return send(res, 404, { error: `not mocked: ${host}${url.pathname}` });
    } catch (e) {
      log({ error: String(e && e.stack || e) });
      return send(res, 500, { error: String(e.message || e) });
    }
  });
});
server.listen(PORT, '127.0.0.1', () => console.log(`mock APIs on https://127.0.0.1:${PORT}, state in ${STATE}`));

// Ollama, plain HTTP like a local Ollama server.
if (args['ollama-port']) {
  require('http').createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; }); req.on('end', () => {
      let body = {}; try { body = JSON.parse(raw || '{}'); } catch (e) { /* keep empty */ }
      log({ host: 'ollama', method: req.method, path: req.url });
      record('llm.jsonl', { provider: 'ollama', model: body.model, prompt: String(body.prompt || '').slice(0, 4000) });
      if (req.url.startsWith('/api/generate')) {
        if (faults().ollama_status) return send(res, Number(faults().ollama_status), { error: 'Injected fault (demo): local model unavailable' });
        const c = llmResponse('ollama', raw) || { has_obligation: false };
        return send(res, 200, { model: body.model, response: typeof c === 'string' ? c : JSON.stringify(c), done: true });
      }
      return send(res, 404, { error: 'not mocked' });
    });
  }).listen(Number(args['ollama-port']), '127.0.0.1', () => console.log(`mock Ollama on http://127.0.0.1:${args['ollama-port']}`));
}

// Paperless-ngx, plain HTTP like a self-hosted instance on the local stack. Synthetic data only.
const PL_FILE = path.join(STATE, 'paperless.json');
const PL_TOKEN = 'Token demo-paperless-token';
const PL_CSRF = 'demo-csrf-token';
function plLoad() { for (let i = 0; i < 5; i++) { try { return JSON.parse(fs.readFileSync(PL_FILE, 'utf8')); } catch (e) { /* retry */ } } return { documents: [], correspondents: [], next_corr_id: 100 }; }
function plSave(d) { const tmp = PL_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(d, null, 2)); fs.renameSync(tmp, PL_FILE); }
if (args['paperless-port']) {
  require('http').createServer((req, res) => {
    let raw = ''; req.on('data', (c) => { raw += c; }); req.on('end', () => {
      const url = new URL(req.url, 'http://paperless.local');
      let body = {}; try { body = raw ? JSON.parse(raw) : {}; } catch (e) { body = { _raw: raw.slice(0, 500) }; }
      log({ host: 'paperless', method: req.method, path: url.pathname + url.search });
      record('paperless.jsonl', { method: req.method, path: url.pathname + url.search, body, csrf: req.headers['x-csrftoken'] || null, cookie: req.headers.cookie || null });
      if (req.headers.authorization !== PL_TOKEN) return send(res, 401, { detail: 'Invalid token.' });
      if ((faults().paperless_fail || []).some((f) => url.pathname.includes(f))) return send(res, 500, { detail: 'Injected fault (demo)' });
      const d = plLoad();
      const docOut = (x) => ({ id: x.id, title: x.title, content: x.content, correspondent: x.correspondent, tags: x.tags, added: x.added });
      if (url.pathname === '/api/demo-csrf/' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': `csrftoken=${PL_CSRF}; Path=/; SameSite=Lax` }); return res.end('{}');
      }
      if (url.pathname === '/api/documents/' && req.method === 'GET') {
        const none = (url.searchParams.get('tags__id__none') || '').split(',').filter(Boolean).map(Number);
        const hits = d.documents.filter((x) => !x.tags.some((t) => none.includes(t))).sort((a, b) => String(a.added).localeCompare(String(b.added)));
        const size = Number(url.searchParams.get('page_size') || 25);
        return send(res, 200, { count: hits.length, results: hits.slice(0, size).map(docOut) });
      }
      if (url.pathname === '/api/documents/bulk_edit/' && req.method === 'POST') {
        if (body.method !== 'add_tag') return send(res, 400, { detail: 'unsupported method' });
        for (const id of body.documents || []) { const x = d.documents.find((y) => y.id === id); if (x && !x.tags.includes(body.parameters.tag)) x.tags.push(body.parameters.tag); }
        plSave(d); return send(res, 200, { result: 'OK' });
      }
      const dm = /^\/api\/documents\/(\d+)\/$/.exec(url.pathname);
      if (dm && req.method === 'PATCH') {
        if (req.headers['x-csrftoken'] !== PL_CSRF || !String(req.headers.cookie || '').includes(`csrftoken=${PL_CSRF}`)) return send(res, 403, { detail: 'CSRF Failed' });
        const x = d.documents.find((y) => y.id === Number(dm[1])); if (!x) return send(res, 404, { detail: 'Not found.' });
        if (typeof body.title === 'string') x.title = body.title;
        if (body.correspondent !== undefined) x.correspondent = body.correspondent;
        plSave(d); return send(res, 200, docOut(x));
      }
      if (url.pathname === '/api/correspondents/' && req.method === 'GET') {
        const q = url.searchParams.get('name__iexact');
        const hits = q === null ? d.correspondents : d.correspondents.filter((c) => c.name.toLowerCase() === q.toLowerCase());
        // document_count as Paperless-ngx returns it (documents filed under the correspondent)
        return send(res, 200, { count: hits.length, results: hits.map((c) => ({ ...c, document_count: d.documents.filter((x) => x.correspondent === c.id).length })) });
      }
      if (url.pathname === '/api/correspondents/' && req.method === 'POST') {
        if (!body.name) return send(res, 400, { name: ['This field is required.'] });
        const c = { id: d.next_corr_id++, name: body.name }; d.correspondents.push(c); plSave(d); return send(res, 201, c);
      }
      return send(res, 404, { detail: `not mocked: ${req.method} ${url.pathname}` });
    });
  }).listen(Number(args['paperless-port']), '127.0.0.1', () => console.log(`mock Paperless-ngx on http://127.0.0.1:${args['paperless-port']}`));
}
