#!/usr/bin/env node
// Privacy scan over every text file of the repository (not only workflows): looks for personal or
// infrastructure data that a secret scanner does not flag. Generic patterns only; names of people
// and organizations are reviewed outside this repository, because a list of them would itself leak.
//   P-1 email addresses outside reserved example domains
//   P-2 phone numbers outside the reserved 555 range
//   P-3 IPv4 addresses other than loopback, the unspecified address and the two public probe targets
//   P-4 URL hosts outside an allow-list of public API, documentation and reserved example hosts
//   P-5 home-directory paths (/home/<user>, /Users/<user>, C:\Users\<user>)
//   P-6 long numeric identifiers (9+ digits) other than the documented placeholder
// Node 20+, no dependencies, no network. Exit 1 on any finding.
// Usage: node tests/privacy_scan.js [--root <repo root>] | node tests/privacy_scan.js --self-test
'use strict';
const fs = require('fs');
const path = require('path');

const EMAIL_OK = /@(example\.(com|org|net)|[a-z0-9-]+\.example|[a-z0-9.-]+\.iam\.gserviceaccount\.example)$/i;
const IP_OK = new Set(['127.0.0.1', '0.0.0.0', '1.1.1.1', '8.8.8.8']);
const HOST_OK = [/^localhost$/, /^127\.0\.0\.1$/, /^0\.0\.0\.0$/, /(^|\.)example\.(com|org|net)$/, /\.example$/, /\.local$/, /^<[A-Z_]+>$/,
  /^api\.openai\.com$/, /^api\.anthropic\.com$/, /^api\.telegram\.org$/, /^(sheets|oauth2|www|tasks)\.googleapis\.com$/, /^mail\.google\.com$/,
  /^github\.com$/, /^docs\.github\.com$/, /^docs\.n8n\.io$/, /^developers\.google\.com$/, /^core\.telegram\.org$/, /^platform\.openai\.com$/,
  /^registry\.npmjs\.org$/, /^www\.w3\.org$/, /^json-schema\.org$/, /^mermaid\.js\.org$/, /^n8n\.io$/];
const NUM_OK = new Set(['100000001']);
const SKIP_DIRS = new Set(['.git', 'node_modules']);
const TEXT = /\.(md|mmd|json|js|sh|py|yml|yaml|sql|txt)$/i;

function scanText(file, text) {
  const out = [];
  const add = (check, line, value) => out.push({ check, file, line, value });
  text.split('\n').forEach((ln, i) => {
    const n = i + 1;
    for (const m of ln.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)) if (!EMAIL_OK.test(m[0])) add('P-1', n, m[0]);
    for (const m of ln.matchAll(/(?<![\w.-])(\+?1[\s.-]?)?\(?([2-9]\d{2})\)?[\s.-](\d{3})[\s.-](\d{4})(?![\w-])/g)) if (m[2] !== '555' && m[3] !== '555') add('P-2', n, m[0].trim()); // 555 = reserved fictional numbers
    for (const m of ln.matchAll(/(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\d.])/g)) if (!IP_OK.has(m[0]) && m.slice(1).every((x) => Number(x) <= 255) && !/[§v]$/.test(ln.slice(0, m.index))) add('P-3', n, m[0]); // not a section or version number
    for (const m of ln.matchAll(/https?:\/\/([^/\s"'`)<>\]]+)/g)) { const host = m[1].split(':')[0].toLowerCase(); if (!HOST_OK.some((rx) => rx.test(host)) && !host.includes('${') && !host.includes('<')) add('P-4', n, host); }
    for (const m of ln.matchAll(/(\/home\/|\/Users\/|C:\\\\?Users\\\\?)([A-Za-z0-9._-]+)/g)) if (!['runner', 'user', 'example', '<user>', 'USER'].includes(m[2])) add('P-5', n, m[0]);
    for (const m of ln.matchAll(/(?<![\w.-])\d{9,}(?![\w.-])/g)) if (!NUM_OK.has(m[0]) && !/^1?555\d{7}$/.test(m[0])) add('P-6', n, m[0]); // 555 = reserved fictional phone numbers
  });
  return out;
}

function walk(dir, files = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, files); else if (TEXT.test(e.name)) files.push(p);
  }
  return files;
}

// Documented exceptions: generated results carry run timestamps in milliseconds (13 digits) and a
// workflow run id in the README; they are not identifiers of people or infrastructure.
const ALLOW = [
  { check: 'P-6', file: /^demo\/results\//, value: /^1\d{12}$/ },
  { check: /./, file: /^tests\/(privacy_scan|guard_negative_controls)\.js$/, value: /./ }, // negative controls: injected bad values on purpose
  { check: 'P-6', file: /^tests\/run_code_node_tests\.js$/, value: /^(4111111111111111|98765432100|1234567890)$/ }, // standard test card number and synthetic digit runs for the masking tests
  { check: 'P-6', file: /^demo\/(fixtures\/documents\.json|scripts\/run_demo_d\.js|results\/(first-run\/)?demo_d_[a-z0-9_]+\.(json|md))$/, value: /^(1234567890|9876543210)$/ }, // synthetic account numbers for the Bridge Sender G5 mask cases (D-42, D-45..D-47)
  { check: 'P-6', file: /^demo\/scripts\/prepare_demo\.js$/, value: /^315360000(000)?$/ }, // ten-year expiry of a dummy OAuth token (seconds, milliseconds)
  { check: 'P-6', file: /^README\.md$/, value: /^47436698624$/ }, // Public GitHub Actions run id of the v0.9.5 CI run
];

function selfTest() {
  const bad = 'mail a.person@realmail.test, call (213) 867-5309, host 192.168.4.20, see https://intranet.corp.test/x, path /home/alice/p12, chat 987654321';
  const good = 'demo user@example.com +1 555 010 0000 127.0.0.1 https://api.openai.com/v1 /home/runner 100000001';
  const b = new Set(scanText('t', bad).map((f) => f.check)); const g = scanText('t', good);
  const want = ['P-1', 'P-2', 'P-3', 'P-4', 'P-5', 'P-6'];
  const ok = want.every((c) => b.has(c)) && g.length === 0;
  for (const c of want) console.log(`${b.has(c) ? 'PASS' : 'FAIL'} ${c} catches its injected example`);
  console.log(`${g.length === 0 ? 'PASS' : 'FAIL'} reserved and allow-listed values pass${g.length ? ' ' + JSON.stringify(g) : ''}`);
  console.log(`\n${ok ? 'self-test passed' : 'self-test FAILED'}`); process.exit(ok ? 0 : 1);
}

if (process.argv.includes('--self-test')) selfTest();
const ri = process.argv.indexOf('--root');
const ROOT = path.resolve(ri > 0 ? process.argv[ri + 1] : path.join(__dirname, '..'));
const files = walk(ROOT);
const findings = files.flatMap((f) => scanText(path.relative(ROOT, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')))
  .filter((x) => !ALLOW.some((a) => (a.check instanceof RegExp ? a.check.test(x.check) : a.check === x.check) && a.file.test(x.file) && a.value.test(x.value)));
for (const x of findings) console.log(`FINDING ${x.check} ${x.file}:${x.line} ${x.value}`);
console.log(`${files.length} text files scanned, ${findings.length} finding(s)`);
process.exit(findings.length ? 1 : 0);
