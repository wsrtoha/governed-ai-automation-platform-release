#!/usr/bin/env node
// Structural and sanitization guard for the sanitized workflow exports.
// Node 20+, no dependencies, no network. Exit code 1 on any violation.
//
// Checks, per workflows/<category>/*.sanitized.json (the WHOLE file: every key and value):
//   W-1  parses as JSON and has nodes[] and connections{}; only known top-level keys
//   W-2  "active" is false
//   W-3  every credential reference uses the placeholder id
//   W-4  every connection points at an existing node
//   W-5  pinData is empty (no captured payloads)
//   W-6  webhook paths are demo paths ("demo-…") and unique across the repository
//   W-7  no e-mail address other than user@example.com; no URL to a non-public host
//   W-8  every Execute Workflow reference and settings.errorWorkflow resolves: either to the
//        export id of a file in this repository, or to an EXCLUDED-… alias listed in
//        workflows/references.json; the manifest lists exactly the references that exist
//   W-9  UUID-shaped values use the regenerated prefix 00000000-0000-4000-8000-
//   W-10 no opaque identifier-like token (16+ letters and digits, mixed) other than the
//        export ids and the documented allow-list
//   W-11 every Code node and every {{ }} expression compiles as JavaScript (a sanitizer
//        placeholder pasted into code, such as <NUMERIC_ID>, would break the workflow)
//   W-12 every static JSON parameter (jsonExample, jsonBody and similar, not an expression) parses
//   W-13 every node id is a regenerated UUID (00000000-0000-4000-8000-<12 hex>) and unique in its
//        workflow, and no "id" inside node parameters (assignment, condition ids) is a sanitizer
//        placeholder such as <GOOGLE_FILE_ID>
//   W-14 workflow-id egress: every "workflowId" key in any node, whatever the node type, holds an
//        export id or an EXCLUDED- alias (W-8 covers Execute Workflow nodes only); no
//        cachedResultName / cachedResultUrl key anywhere (n8n caches the referenced workflow's or
//        document's name and URL there); no string contains an n8n editor path /workflow/<id>
// Usage: node tests/validate_workflows.js [--root <repo root>]

'use strict';
const fs = require('fs');
const path = require('path');

const rootArg = process.argv.indexOf('--root');
const REPO = rootArg > 0 ? path.resolve(process.argv[rootArg + 1]) : path.join(__dirname, '..');
const ROOT = path.join(REPO, 'workflows');
const CRED_PLACEHOLDER = 'REPLACE_WITH_TEST_CREDENTIAL';
const TOP_KEYS = new Set(['id', 'name', 'nodes', 'connections', 'active', 'settings', 'meta', 'tags', 'pinData']);
const PUBLIC_HOSTS = new Set([
  'api.openai.com',
  'api.anthropic.com',
  'www.googleapis.com',
  'sheets.googleapis.com',
  'gmail.googleapis.com',
  'api.telegram.org',
  'mail.google.com', // Gmail deep links, account replaced by user@example.com
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_PREFIX = '00000000-0000-4000-8000-';
const EXPORT_ID = /^pf[0-9a-f]{14}$/;
// Documented exceptions to W-10, each with its reason.
const OPAQUE_ALLOW = new Map([
  ['26146320514153e7', 'example chain hash in an Audit Chain Verify comment explaining the scientific-notation defect'], // pragma: allowlist secret
]);
const OPAQUE = /(?<![A-Za-z0-9])(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{16,}(?![A-Za-z0-9])/g;

function listFiles() {
  const out = [];
  for (const cat of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (!cat.isDirectory()) continue;
    for (const f of fs.readdirSync(path.join(ROOT, cat.name))) {
      if (f.endsWith('.sanitized.json')) out.push(path.join(ROOT, cat.name, f));
    }
  }
  return out.sort();
}
// Walk every key and value; fn(string, isKey, jsonPath)
function walk(value, fn, p = '$') {
  if (typeof value === 'string') fn(value, false, p);
  else if (Array.isArray(value)) value.forEach((v, i) => walk(v, fn, `${p}[${i}]`));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) { fn(k, true, `${p}.${k}`); walk(v, fn, `${p}.${k}`); }
}

const failures = [];
const files = listFiles();
const parsed = [];
for (const file of files) {
  const rel = path.relative(REPO, file);
  try { parsed.push({ rel, wf: JSON.parse(fs.readFileSync(file, 'utf8')) }); }
  catch (e) { failures.push(`W-1 ${rel}: invalid JSON (${e.message})`); }
}
const exportIds = new Map(parsed.map(({ rel, wf }) => [wf.id, rel]));
let manifest = { references: [] };
const manifestFile = path.join(ROOT, 'references.json');
try { manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')); }
catch (e) { failures.push(`W-8 workflows/references.json: missing or invalid (${e.message})`); }
const manifestKeys = new Set((manifest.references || []).map((r) => `${r.source_file}|${r.node}|${r.target}`));
const seenRefs = new Set();
const webhookPaths = new Map();

for (const { rel, wf } of parsed) {
  const fail = (id, msg) => failures.push(`${id} ${rel}: ${msg}`);
  if (!Array.isArray(wf.nodes) || typeof wf.connections !== 'object') { fail('W-1', 'missing nodes[] or connections{}'); continue; }
  for (const k of Object.keys(wf)) if (!TOP_KEYS.has(k)) fail('W-1', `unexpected top-level key "${k}"`);
  if (!EXPORT_ID.test(String(wf.id))) fail('W-1', 'workflow id is not a placeholder export id (pf + 14 hex)');
  if (wf.active !== false) fail('W-2', `active is ${JSON.stringify(wf.active)}`);

  const names = new Set(wf.nodes.map((n) => n.name));
  const checkRef = (where, value) => {
    const key = `${rel}|${where}|${value}`;
    seenRefs.add(key);
    if (exportIds.has(value)) { if (!manifestKeys.has(key)) fail('W-8', `${where}: reference to ${exportIds.get(value)} is not listed in references.json`); return; }
    if (typeof value === 'string' && value.startsWith('EXCLUDED-')) { if (!manifestKeys.has(key)) fail('W-8', `${where}: excluded alias "${value}" is not listed in references.json`); return; }
    fail('W-8', `${where}: reference does not resolve to an export id or a documented EXCLUDED- alias`);
  };
  const nodeIds = new Set();
  for (const node of wf.nodes) {
    if (!/^00000000-0000-4000-8000-[0-9a-f]{12}$/.test(String(node.id))) fail('W-13', `node "${node.name}" id ${JSON.stringify(node.id)} is not a regenerated UUID`);
    else if (nodeIds.has(node.id)) fail('W-13', `node "${node.name}" id ${node.id} is duplicated`);
    nodeIds.add(node.id);
    const innerIds = (o, at) => { if (Array.isArray(o)) o.forEach((v, i) => innerIds(v, `${at}[${i}]`)); else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { if (k === 'id' && typeof v === 'string' && /^<[A-Z_]+>$/.test(v)) fail('W-13', `node "${node.name}" ${at}.id is the placeholder ${v}`); else innerIds(v, `${at}.${k}`); } };
    innerIds(node.parameters || {}, 'parameters');
  }
  for (const node of wf.nodes) {
    for (const [type, ref] of Object.entries(node.credentials || {})) {
      if (!ref || ref.id !== CRED_PLACEHOLDER) fail('W-3', `node "${node.name}" credential ${type} is not a placeholder`);
    }
    if (node.type === 'n8n-nodes-base.webhook') {
      const p = node.parameters && node.parameters.path;
      if (!/^demo-[a-z0-9-]+$/.test(String(p))) fail('W-6', `node "${node.name}" webhook path is not a demo path`);
      else if (webhookPaths.has(p)) fail('W-6', `webhook path "${p}" also used in ${webhookPaths.get(p)}`);
      else webhookPaths.set(p, rel);
    }
    if (node.type === 'n8n-nodes-base.executeWorkflow') {
      const w = node.parameters && node.parameters.workflowId;
      checkRef(node.name, w && typeof w === 'object' ? w.value : w);
    }
  }
  for (const node of wf.nodes) {
    (function wfIds(o, at) {
      if (Array.isArray(o)) return o.forEach((v, i) => wfIds(v, `${at}[${i}]`));
      if (!o || typeof o !== 'object') return;
      for (const [k, v] of Object.entries(o)) {
        if (k === 'cachedResultName' || k === 'cachedResultUrl') fail('W-14', `node "${node.name}" ${at}.${k} is present (cached name or URL of a referenced object)`);
        if (k === 'workflowId') {
          const val = v && typeof v === 'object' ? v.value : v;
          if (!(typeof val === 'string' && (EXPORT_ID.test(val) || val.startsWith('EXCLUDED-')))) fail('W-14', `node "${node.name}" ${at}.workflowId is not an export id or an EXCLUDED- alias`);
        }
        wfIds(v, `${at}.${k}`);
      }
    })(node.parameters || {}, 'parameters');
  }
  walk(wf, (s, isKey, p) => { if (/\/workflows?\/(?!pf[0-9a-f]{14}\b)[A-Za-z0-9]{8,}/.test(s)) fail('W-14', `n8n editor path with a workflow id at ${p}`); });
  if (wf.settings && wf.settings.errorWorkflow !== undefined) checkRef('settings.errorWorkflow', wf.settings.errorWorkflow);

  for (const [src, outputs] of Object.entries(wf.connections)) {
    if (!names.has(src)) fail('W-4', `connection source "${src}" is not a node`);
    for (const branches of Object.values(outputs || {})) {
      for (const branch of branches || []) {
        for (const link of branch || []) {
          if (link && !names.has(link.node)) fail('W-4', `"${src}" points at missing node "${link.node}"`);
        }
      }
    }
  }
  if (wf.pinData && Object.keys(wf.pinData).length > 0) fail('W-5', 'pinData is not empty');

  const GLOBALS = ['$', '$json', '$input', '$execution', '$workflow', '$now', '$today', '$vars', '$items', '$node', '$prevNode', '$runIndex', '$itemIndex', 'DateTime', 'require'];
  for (const node of wf.nodes) {
    const c = node.parameters && node.parameters.jsCode;
    if (typeof c === 'string') {
      try { new Function(...GLOBALS, `return (async () => {\n${c}\n});`); } catch (e) { fail('W-11', `Code node "${node.name}" does not compile: ${e.message}`); }
    }
    const JSON_KEYS = new Set(['jsonExample', 'jsonBody', 'jsonOutput', 'jsonParameters', 'jsonHeaders', 'jsonQuery']);
    (function staticJson(v, key) {
      if (typeof v === 'string') { if (JSON_KEYS.has(key) && !v.startsWith('=') && v.trim()) { try { JSON.parse(v); } catch (e) { fail('W-12', `node "${node.name}" ${key} is not valid JSON: ${e.message}`); } } }
      else if (Array.isArray(v)) v.forEach((x) => staticJson(x, key));
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) staticJson(x, k);
    })(node.parameters || {}, '');
    walk(node.parameters || {}, (str, isKey) => {
      if (isKey || !str.startsWith('=') || !str.includes('{{')) return;
      for (const m of str.matchAll(/\{\{([\s\S]*?)\}\}/g)) {
        try { new Function(...GLOBALS, `return (${m[1]});`); } catch (e) { fail('W-11', `expression in node "${node.name}" does not compile: ${e.message}`); }
      }
    });
  }

  walk(wf, (s, isKey, p) => {
    for (const m of s.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) {
      if (m[0].toLowerCase() !== 'user@example.com') fail('W-7', `e-mail-like string at ${p}`);
    }
    for (const m of s.matchAll(/https?:\/\/([^\/\s"'`<>{}$\\]+)/g)) {
      const host = m[1].toLowerCase().split(':')[0];
      if (!PUBLIC_HOSTS.has(host)) fail('W-7', `URL host "${host}" at ${p} is not on the public allow-list`);
    }
    if (!isKey && UUID.test(s) && !s.toLowerCase().startsWith(UUID_PREFIX)) fail('W-9', `UUID at ${p} is not regenerated`);
    for (const m of s.matchAll(OPAQUE)) {
      const t = m[0];
      if (exportIds.has(t) || OPAQUE_ALLOW.has(t)) continue;
      if (/^[0-9a-f]{12}$/.test(t.slice(-12)) && s.toLowerCase().startsWith(UUID_PREFIX)) continue;
      if (/^[a-z][A-Za-z]*OAuth2Api$/.test(t)) continue;       // n8n credential type names, e.g. googleSheetsOAuth2Api
      if (/^[a-z0-9]{2,12}0{6,}\d{0,3}$/.test(t)) continue;      // hand-written zero-padded condition ids, e.g. ach255gate0000001
      fail('W-10', `opaque identifier-like token at ${p}`);
    }
  });
}
for (const r of manifest.references || []) {
  if (!seenRefs.has(`${r.source_file}|${r.node}|${r.target}`)) failures.push(`W-8 workflows/references.json: stale entry ${r.source_file} / ${r.node}`);
}
if (files.length === 0) failures.push('W-1 no workflow files found');

for (const f of failures) console.log(`FAIL ${f}`);
console.log(`\n${files.length} workflow files checked, ${seenRefs.size} cross-workflow references, ${failures.length} violations`);
process.exit(failures.length ? 1 : 0);
