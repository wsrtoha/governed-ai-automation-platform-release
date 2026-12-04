#!/usr/bin/env node
// Egress accounting after a demo run: every request the mocks received must be addressed to a
// mocked host, and the counts per host are recorded. This only sees what reached the mocks; it
// does not by itself prove that nothing else left the machine. That proof is the network
// namespace plus the negative probes in check_isolation.js (network_isolation.json), which this
// check requires to be present and passing unless the run was explicitly not isolated.
'use strict';
const fs = require('fs');
const path = require('path');
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? a.concat([[v.slice(2), arr[i + 1]]]) : a), []));
const STATE = path.resolve(args.state); const RESULTS = path.resolve(args.results);
const ALLOWED = new Set(['sheets.googleapis.com', 'oauth2.googleapis.com', 'www.googleapis.com', 'api.telegram.org', 'api.openai.com', 'ollama', 'paperless']);
const lines = fs.readFileSync(path.join(STATE, 'requests.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse).filter((r) => r.host);
const byHost = {}; for (const r of lines) byHost[r.host] = (byHost[r.host] || 0) + 1;
const unexpected = Object.keys(byHost).filter((h) => !ALLOWED.has(h));
let iso = { enforced: false };
try { iso = JSON.parse(fs.readFileSync(path.join(RESULTS, 'network_isolation.json'), 'utf8')); } catch (e) { iso = { enforced: false, note: 'network_isolation.json missing' }; }
const isoOk = iso.enforced ? iso.pass === true : process.env.ISOLATE_NET === '0';
const out = { checked_requests: lines.length, by_host: byHost, unexpected_hosts: unexpected, network_isolation_enforced: !!iso.enforced, network_isolation_pass: iso.enforced ? iso.pass === true : null, pass: unexpected.length === 0 && isoOk };
fs.writeFileSync(path.join(RESULTS, 'egress_check.json'), JSON.stringify(out, null, 2));
console.log(`${out.pass ? 'PASS' : 'FAIL'} egress: ${lines.length} requests to mocks, hosts ${JSON.stringify(byHost)}; isolation ${iso.enforced ? (iso.pass ? 'enforced and proven' : 'NOT proven') : 'not enforced (ISOLATE_NET=0)'}`);
process.exit(out.pass ? 0 : 1);
