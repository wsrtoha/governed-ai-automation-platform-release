#!/usr/bin/env node
// Network isolation check, run INSIDE the demo's private network namespace after the mocks start.
// Negative probes try to leave the machine WITHOUT any proxy (direct TCP, DNS, a no-proxy HTTPS
// request, the original outbound proxy); every one must fail. Positive controls prove the probes
// are not failing for a trivial reason: the mocked hosts resolve to loopback and answer.
// Result: <results>/network_isolation.json; exit 1 if any negative probe succeeds or a control fails.
'use strict';
const fs = require('fs');
const os = require('os');
const net = require('net');
const dns = require('dns');
const https = require('https');
const path = require('path');
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? a.concat([[v.slice(2), arr[i + 1]]]) : a), []));
const RESULTS = path.resolve(args.results);
const tcp = (host, port) => new Promise((res) => {
  const s = net.connect({ host, port, timeout: 4000 });
  s.on('connect', () => { s.destroy(); res({ reached: true }); });
  s.on('timeout', () => { s.destroy(); res({ reached: false, error: 'timeout' }); });
  s.on('error', (e) => res({ reached: false, error: e.code || e.message }));
});
const lookup = (h) => new Promise((res) => dns.lookup(h, (e, a) => res(e ? { reached: false, error: e.code } : { reached: true, address: a })));
const get = (url) => new Promise((res) => {
  const r = https.get(url, { agent: false, timeout: 5000 }, (x) => { x.resume(); res({ reached: true, status: x.statusCode }); });
  r.on('timeout', () => { r.destroy(); res({ reached: false, error: 'timeout' }); });
  r.on('error', (e) => res({ reached: false, error: e.code || e.message }));
});
(async () => {
  const negative = {
    'dns example.com': await lookup('example.com'),
    'tcp 1.1.1.1:443 (no proxy)': await tcp('1.1.1.1', 443),
    'tcp 8.8.8.8:53 (no proxy)': await tcp('8.8.8.8', 53),
    'https://example.com (agent:false, no proxy)': await get('https://example.com/'),
  };
  if (process.env.ORIG_PROXY) {
    try { const u = new URL(process.env.ORIG_PROXY); negative['original outbound proxy (host:port only)'] = await tcp(u.hostname, Number(u.port) || 80); } catch (e) { /* unparsable: nothing to probe */ }
  }
  let telegram = { reached: false };
  for (let i = 0; i < 20 && !telegram.reached; i++) { telegram = await get('https://api.telegram.org/'); if (!telegram.reached) await new Promise((r) => setTimeout(r, 500)); }
  const positive = { 'api.telegram.org resolves to loopback': await lookup('api.telegram.org'), 'mock answers on api.telegram.org': telegram };
  const ifaces = Object.keys(os.networkInterfaces());
  const negOk = Object.values(negative).every((r) => !r.reached);
  const posOk = positive['api.telegram.org resolves to loopback'].address === '127.0.0.1' && telegram.reached;
  const ifOk = ifaces.every((i) => i === 'lo');
  const out = { enforced: true, method: 'private network namespace (unshare --net), loopback only; private /etc/hosts via bind mount', interfaces: ifaces, negative_probes: negative, positive_controls: positive, pass: negOk && posOk && ifOk };
  fs.writeFileSync(path.join(RESULTS, 'network_isolation.json'), JSON.stringify(out, null, 2));
  for (const [k, v] of Object.entries(negative)) console.log(`${v.reached ? 'FAIL' : 'PASS'} blocked: ${k} (${v.error || 'reached'})`);
  for (const [k, v] of Object.entries(positive)) console.log(`${v.reached ? 'PASS' : 'FAIL'} control: ${k}`);
  console.log(`${ifOk ? 'PASS' : 'FAIL'} interfaces: ${ifaces.join(',')}`);
  process.exit(out.pass ? 0 : 1);
})();
