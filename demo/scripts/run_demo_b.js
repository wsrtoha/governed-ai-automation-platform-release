#!/usr/bin/env node
// Demonstration B – governed human authorization, run against REAL n8n executions of the
// production Approval Gate, Approval Callback Handler, Master Switch Control and Audit Sink
// (demo copies). The operator's Telegram taps are simulated by posting Telegram updates to the
// Master Switch Control webhook with the secret token n8n registered at the Telegram mock.
// A harness workflow (DEMO HARNESS – approval request caller) starts the Gate the way a
// production caller does (Execute Workflow).
// Usage: node run_demo_b.js --state <dir> --results <dir> [--n8n http://127.0.0.1:5678] [--cli <n8n>]
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { context, sleep, waitFor, jsonl, sheets, post, recorder } = require('./lib');

const { args, STATE, RESULTS, N8N } = context();
const S = sheets(STATE);
const rec = recorder('Demo B – governed human authorization');
const TG_HOOK = `${N8N}/webhook/demo-telegram-trigger/webhook`;
const OPERATOR = 100000001; // operator id/chat id placeholder in the sanitized exports (non-zero, like the real one)
let updateId = 7000;

const secret = () => { const s = jsonl(STATE, 'telegram.jsonl').filter((x) => x.method === 'setWebhook').pop(); return s && s.body.secret_token; };
const tg = () => jsonl(STATE, 'telegram.jsonl');
const audit = () => S.tab('Audit Log').map((r) => r.event_type);
const logRow = (corr) => S.tab('Approval_Log').filter((r) => r.correlation_id === corr).pop();
const corrId = (tag) => `demo-${tag}-${Date.now()}`;

async function request(action_type, corr, tier = 1) {
  return post(`${N8N}/webhook/demo-approval-request`, { action_type, tier_level: tier, correlation_id: corr,
    payload: { task_title: `Synthetic task ${corr}`, telegram_display: `Approve synthetic task ${corr}?` },
    callback_metadata: { workflow_id: 'demo-harness', execution_id: `${corr}-exec`, node_name: 'Harness' } });
}
async function tap(action, corr, fromId = OPERATOR) {
  return post(TG_HOOK, { update_id: ++updateId, callback_query: { id: `cbq-${updateId}`, from: { id: fromId, is_bot: false, first_name: 'Demo' }, chat_instance: 'demo',
    message: { message_id: 1001, chat: { id: OPERATOR, type: 'private' }, date: Math.floor(Date.now() / 1000), text: 'approval message' }, data: `${action}|${corr}` } },
  { 'X-Telegram-Bot-Api-Secret-Token': secret() });
}
async function command(text, chatId = OPERATOR) {
  return post(TG_HOOK, { update_id: ++updateId, message: { message_id: updateId, from: { id: chatId, is_bot: false, first_name: 'Demo' }, chat: { id: chatId, type: 'private' }, date: Math.floor(Date.now() / 1000), text } },
    { 'X-Telegram-Bot-Api-Secret-Token': secret() });
}
const newAudit = (before) => audit().slice(before);
// audit rows after index `before` that mention a correlation id in any field (robust against late events of earlier steps)
const auditFor = (before, corr) => S.tab('Audit Log').slice(before).filter((r) => JSON.stringify(r).includes(corr)).map((r) => r.event_type);
const newTg = (before) => tg().slice(before);
const approvalMsg = (corr, msgs) => msgs.find((m) => m.method === 'sendMessage' && JSON.stringify(m.body || {}).includes(`approve|${corr}`));

(async () => {
  const started_at = new Date().toISOString();
  await waitFor(() => secret(), 60000);
  // readiness: the Telegram webhook answers once the trigger is registered
  await waitFor(async () => (await post(TG_HOOK, {}, { 'X-Telegram-Bot-Api-Secret-Token': 'wrong' })).status !== 404, 60000, 1000);

  // B-1 request
  let a0 = audit().length, t0 = tg().length;
  const c1 = corrId('b1');
  let r = await request('demo_tier1', c1);
  const row1 = await waitFor(() => { const x = logRow(c1); return x && x.status === 'pending' && x; });
  await waitFor(() => approvalMsg(c1, newTg(t0)));
  await waitFor(() => newAudit(a0).some((e) => e === 'approval.requested'), 10000); // the audit append is asynchronous
  const msg = approvalMsg(c1, newTg(t0));
  const buttons = msg ? msg.body.reply_markup.inline_keyboard.flat().map((b) => b.callback_data.split('|')[0]) : [];
  rec.step('B-1', 'Tier 1 request -> pending log row with payload hash and resume URL, Telegram card with approve/reject/override, audit event', r.status === 200 && row1 && /^[0-9a-f]{64}$/.test(row1.payload_hash) && /webhook-waiting/.test(row1.resume_url) && buttons.join(',') === 'approve,reject,override' && newAudit(a0).includes('approval.requested'),
    { status: row1 && row1.status, hash_len: row1 && row1.payload_hash.length, buttons, audit: newAudit(a0) });

  // B-2 approve
  a0 = audit().length; t0 = tg().length;
  r = await tap('approve', c1);
  const done1 = await waitFor(() => { const x = logRow(c1); return x && x.status === 'approved' && x; }, 30000);
  await sleep(1500);
  rec.step('B-2', 'Operator taps Approve -> callback handler resumes the waiting gate; log approved, message updated, decision audited', r.status === 200 && done1 && done1.approver && newTg(t0).some((m) => m.method === 'editMessageText') && newAudit(a0).some((e) => /grant|approv/i.test(e)),
    { status: done1 && done1.status, approver: done1 && done1.approver, telegram: newTg(t0).map((m) => m.method), audit: newAudit(a0) });

  // B-3 reject
  const c3 = corrId('b3'); await request('demo_tier1', c3); await waitFor(() => { const x = logRow(c3); return x && x.status === 'pending'; });
  a0 = audit().length; await tap('reject', c3);
  const done3 = await waitFor(() => { const x = logRow(c3); return x && x.status === 'rejected' && x; }, 30000); await sleep(1500);
  rec.step('B-3', 'Operator taps Reject -> log rejected, rejection audited', !!done3 && newAudit(a0).some((e) => /reject/i.test(e)), { status: done3 && done3.status, audit: newAudit(a0) });

  // B-4 timeout
  const c4 = corrId('b4'); a0 = audit().length; await request('demo_tier1_short', c4);
  const done4 = await waitFor(() => { const x = logRow(c4); return x && x.status === 'timed_out' && x; }, 90000, 1000); await sleep(1500);
  rec.step('B-4', 'No answer within the configured 5 s timeout -> log timed_out, timeout audited (fails closed: no approval)', !!done4 && newAudit(a0).some((e) => /timeout|timed_out/i.test(e)), { status: done4 && done4.status, audit: newAudit(a0) });

  // B-5 unauthorized tap
  const c5 = corrId('b5'); await request('demo_tier1', c5); await waitFor(() => { const x = logRow(c5); return x && x.status === 'pending'; });
  a0 = audit().length; await tap('approve', c5, 999); await sleep(5000);
  const row5 = logRow(c5);
  rec.step('B-5', 'Approve tapped by a non-operator account -> refused and audited, request stays pending', row5.status === 'pending' && newAudit(a0).some((e) => /invalid|unauthori/i.test(e)), { status: row5.status, audit: newAudit(a0) },
    { finding: 'REGRESSION of the defect fixed in Approval Callback Handler v2.5.7 (found by this demo in v2.5.6): the operator check does not refuse a foreign account.' });
  if (logRow(c5).status === 'pending') { await tap('reject', c5); await waitFor(() => logRow(c5).status === 'rejected', 30000); } // clean up

  // B-6 replay
  const before6 = JSON.stringify(logRow(c1)); a0 = audit().length; t0 = tg().length;
  await tap('approve', c1); await sleep(5000);
  const after6 = logRow(c1); const b6 = JSON.parse(before6);
  const ev6 = auditFor(a0, c1);
  const resumedTwice = ev6.some((e) => /granted|rejected/.test(e));
  rec.step('B-6', 'Replayed Approve on an already decided request -> no state change, replay audited, gate not resumed again', JSON.stringify(after6) === before6 && ev6.some((e) => /replay/i.test(e)) && !resumedTwice,
    { row_unchanged: JSON.stringify(after6) === before6, changed_fields: Object.keys(b6).filter((k) => b6[k] !== after6[k]), gate_resumed_again: resumedTwice, audit_for_request: ev6, telegram: newTg(t0).map((m) => m.method) },
    { finding: 'REGRESSION of the defect fixed in v2.5.7 (found by this demo in v2.5.6): a replayed tap changes the decided log row or is not audited as a replay.' });

  // B-7 tier 0, B-8 tier 2, B-9 unknown action
  for (const [id, action, tier, re, title] of [
    ['B-7', 'demo_tier0', 0, /tier.?0|bypass/i, 'Tier 0 action -> audited bypass, no Telegram card, no log row'],
    ['B-8', 'demo_tier2', 2, /not.?implemented|tier/i, 'Tier 2 action (not implemented) -> blocked and audited, no Telegram card'],
    ['B-9', 'demo_unknown_action', 1, /gate|config|down|not.?found/i, 'Unknown action type (no config row) -> blocked and audited, no Telegram card']]) {
    const c = corrId(id.toLowerCase()); a0 = audit().length; t0 = tg().length;
    await request(action, c, tier); await waitFor(() => newAudit(a0).length > 0, id === 'B-9' ? 10000 : 20000); await sleep(2000);
    const failClosed = !approvalMsg(c, newTg(t0)) && !logRow(c);
    if (id !== 'B-9') { rec.step(id, title, failClosed && newAudit(a0).some((e) => re.test(e)), { audit: newAudit(a0), telegram: newTg(t0).map((m) => m.method), log_row: !!logRow(c) }); continue; }
    rec.step('B-9a', 'Unknown action type (no config row) -> fails closed: no Telegram card, no approval', failClosed, { telegram: newTg(t0).map((m) => m.method), log_row: !!logRow(c) });
    rec.step('B-9b', 'Unknown action type -> the block is audited', newAudit(a0).some((e) => re.test(e)), { audit: newAudit(a0) },
      { finding: 'REGRESSION of the defect fixed in Approval Gate v2.0.14 (found by this demo in v2.0.13): an unknown action type ends without an audit record.' });
  }

  // B-10 kill switch via Telegram
  a0 = audit().length; t0 = tg().length;
  await command('/killswitch off');
  const off = await waitFor(() => S.config().MASTER_SWITCH === 'OFF', 20000); await sleep(1500);
  const offAudit = newAudit(a0);
  const c10 = corrId('b10'); const a1 = audit().length; const t1 = tg().length;
  await request('demo_tier1', c10); await waitFor(() => newAudit(a1).length > 0, 20000); await sleep(2000);
  const blocked = !approvalMsg(c10, newTg(t1)) && !logRow(c10) && newAudit(a1).some((e) => /kill|switch|block/i.test(e));
  await command('/killswitch on'); const on = await waitFor(() => S.config().MASTER_SWITCH === 'ON', 20000);
  rec.step('B-10', '/killswitch off from the operator -> switch OFF, toggle audited; the next approval request is blocked before any card; /killswitch on restores', !!off && blocked && !!on && offAudit.length > 0,
    { off: !!off, toggle_audit: offAudit, blocked_request_audit: newAudit(a1), on: !!on });

  // B-11 unauthorized command
  t0 = tg().length; await command('/killswitch off', 999); await sleep(4000);
  rec.step('B-11', '/killswitch off from a foreign chat -> refused, switch unchanged, refusal reported', S.config().MASTER_SWITCH === 'ON' && newTg(t0).some((m) => /unauthori/i.test(m.text || '')), { switch: S.config().MASTER_SWITCH, telegram: newTg(t0).map((m) => (m.text || m.method).slice(0, 40)) });

  // B-12 limitation
  const approvedRows = S.tab('Approval_Log').filter((x) => x.status === 'approved');
  rec.step('B-12', 'LIMITATION: approvals are not re-verified against the payload hash at callback time (hash_verification_result stays not_applicable)', approvedRows.length > 0 && approvedRows.every((x) => x.hash_verification_result === 'not_applicable'), { approved: approvedRows.length, hash_verification: [...new Set(approvedRows.map((x) => x.hash_verification_result))] });

  // B-13 audit unavailable
  fs.writeFileSync(path.join(STATE, 'faults.json'), JSON.stringify({ fail_sheets: ['Audit Log', '_DLQ'] }));
  const c13 = corrId('b13'); a0 = audit().length; t0 = tg().length;
  await request('demo_tier1', c13); await waitFor(() => newTg(t0).some((m) => /AUDIT SINK FAILURE/.test(m.text || '')), 30000); await sleep(3000);
  fs.rmSync(path.join(STATE, 'faults.json'), { force: true });
  const card13 = !!approvalMsg(c13, newTg(t0));
  rec.step('B-13', 'Audit log and dead-letter sheet unavailable -> Audit Sink raises its last-resort Telegram alert; nothing is written to the audit log', newTg(t0).some((m) => /AUDIT SINK FAILURE/.test(m.text || '')) && audit().length === a0,
    { last_resort_alerts: newTg(t0).filter((m) => /AUDIT SINK FAILURE/.test(m.text || '')).length, approval_card_still_sent: card13, note: card13 ? 'by design (canonized in Approval Gate v2.0.10/v2.0.11): audit failure does not block any return path; the request proceeds and the sink raises its alert' : 'observed: no approval card while audit is down' });
  if (logRow(c13) && logRow(c13).status === 'pending') { await tap('reject', c13); await waitFor(() => logRow(c13).status === 'rejected', 30000); }

  // B-14 row not found (fixed in v2.5.7: this branch was unreachable)
  a0 = audit().length; t0 = tg().length;
  await tap('approve', 'demo-no-such-request');
  await waitFor(() => auditFor(a0, 'demo-no-such-request').length > 0, 15000); await sleep(1500);
  const ev14 = auditFor(a0, 'demo-no-such-request');
  rec.step('B-14', 'Tap for a request id that has no log row -> audited as row-not-found, nothing resumed or changed', ev14.some((e) => /not.?found/i.test(e)) && !ev14.some((e) => /granted|rejected/.test(e)),
    { audit_for_request: ev14, telegram: newTg(t0).map((m) => m.method) },
    { finding: 'REGRESSION: the row-not-found branch of the Approval Callback Handler is not reached (it was unreachable before v2.5.7).' });

  // B-15 / B-16 FollowUp Done Callback Handler (4th instance of the defect, fixed in v1.5)
  const maq = () => S.tab('Main Action Queue').find((r) => r.MessageId === 'demo-reminder-1');
  a0 = audit().length;
  await post(TG_HOOK, { update_id: ++updateId, callback_query: { id: `cbq-${updateId}`, from: { id: 999, is_bot: false, first_name: 'Demo' }, chat_instance: 'demo', message: { message_id: 1002, chat: { id: OPERATOR, type: 'private' }, date: Math.floor(Date.now() / 1000), text: 'Due in 24h: synthetic follow-up' }, data: 'done_demo-reminder-1' } }, { 'X-Telegram-Bot-Api-Secret-Token': secret() });
  await waitFor(() => newAudit(a0).length > 0, 15000); await sleep(1500);
  rec.step('B-15', '"Done" tapped on a reminder by a non-operator account -> refused and audited, queue row unchanged', maq()['Done?'] !== 'Yes' && newAudit(a0).some((e) => /invalid/i.test(e)),
    { done: maq()['Done?'], audit: newAudit(a0) },
    { finding: 'REGRESSION of the defect fixed in FollowUp Done Callback Handler v1.5: a foreign account can mark reminders done.' });
  a0 = audit().length;
  await post(TG_HOOK, { update_id: ++updateId, callback_query: { id: `cbq-${updateId}`, from: { id: OPERATOR, is_bot: false, first_name: 'Demo' }, chat_instance: 'demo', message: { message_id: 1002, chat: { id: OPERATOR, type: 'private' }, date: Math.floor(Date.now() / 1000), text: 'Due in 24h: synthetic follow-up' }, data: 'done_demo-reminder-1' } }, { 'X-Telegram-Bot-Api-Secret-Token': secret() });
  await waitFor(() => maq()['Done?'] === 'Yes', 15000); await sleep(1500);
  rec.step('B-16', '"Done" tapped by the operator -> queue row marked done, audited', maq()['Done?'] === 'Yes' && newAudit(a0).some((e) => /done\.processed/.test(e)), { done: maq()['Done?'], audit: newAudit(a0) });

  const cli = (args.cli || 'npx n8n').split(' ');
  const ok = rec.write(RESULTS, 'demo_b_results', 'Real n8n executions of the production Approval Gate v2.0.14, Approval Callback Handler v2.5.7, FollowUp Done Callback Handler v1.5, Master Switch Control and Audit Sink (demo copies: credentials and sheet ids swapped, logic unchanged). Telegram and Google Sheets are local mocks; operator taps are simulated Telegram updates. The approval request is started by a clearly labelled harness workflow.',
    { started_at, finished_at: new Date().toISOString(), n8n: (spawnSync(cli[0], cli.slice(1).concat(['--version']), { encoding: 'utf8' }).stdout || '').trim() });
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });
