# Demo B – governed human authorization: results

Run 2026-12-04T11:20:43.459Z – 2026-12-04T11:21:44.063Z, n8n 2.30.3. **17/17 expectations met, 0 finding(s), 0 failure(s).**

Real n8n executions of the production Approval Gate v2.0.14, Approval Callback Handler v2.5.7, FollowUp Done Callback Handler v1.5, Master Switch Control and Audit Sink (demo copies: credentials and sheet ids swapped, logic unchanged). Telegram and Google Sheets are local mocks; operator taps are simulated Telegram updates. The approval request is started by a clearly labelled harness workflow.

| ID | Expectation | Result | Observed |
|---|---|---|---|
| B-1 | Tier 1 request -> pending log row with payload hash and resume URL, Telegram card with approve/reject/override, audit event | PASS | `{"status":"pending","hash_len":64,"buttons":["approve","reject","override"],"audit":["approval.config.timeout_override","approval.requested"]}` |
| B-2 | Operator taps Approve -> callback handler resumes the waiting gate; log approved, message updated, decision audited | PASS | `{"status":"approved","approver":"Operator","telegram":["editMessageText",""],"audit":["approval.granted"]}` |
| B-3 | Operator taps Reject -> log rejected, rejection audited | PASS | `{"status":"rejected","audit":["approval.callback.processed","approval.rejected"]}` |
| B-4 | No answer within the configured 5 s timeout -> log timed_out, timeout audited (fails closed: no approval) | PASS | `{"status":"timed_out","audit":["approval.config.timeout_override","approval.requested","approval.timeout"]}` |
| B-5 | Approve tapped by a non-operator account -> refused and audited, request stays pending | PASS | `{"status":"pending","audit":["approval.callback.invalid_signature"]}` |
| B-6 | Replayed Approve on an already decided request -> no state change, replay audited, gate not resumed again | PASS | `{"row_unchanged":true,"changed_fields":[],"gate_resumed_again":false,"audit_for_request":["approval.callback.replay_detected"],"telegram":[]}` |
| B-7 | Tier 0 action -> audited bypass, no Telegram card, no log row | PASS | `{"audit":["approval.bypassed.tier_0"],"telegram":[],"log_row":false}` |
| B-8 | Tier 2 action (not implemented) -> blocked and audited, no Telegram card | PASS | `{"audit":["approval.blocked.tier_not_implemented"],"telegram":[],"log_row":false}` |
| B-9a | Unknown action type (no config row) -> fails closed: no Telegram card, no approval | PASS | `{"telegram":[],"log_row":false}` |
| B-9b | Unknown action type -> the block is audited | PASS | `{"audit":["approval.blocked.gate_down"]}` |
| B-10 | /killswitch off from the operator -> switch OFF, toggle audited; the next approval request is blocked before any card; /killswitch on restores | PASS | `{"off":true,"toggle_audit":["master_switch.toggled_off"],"blocked_request_audit":["approval.blocked.kill_switch","master_switch.toggled_on"],"on":true}` |
| B-11 | /killswitch off from a foreign chat -> refused, switch unchanged, refusal reported | PASS | `{"switch":"ON","telegram":["⚠️ Unauthorized command attempt from cha"]}` |
| B-12 | LIMITATION: approvals are not re-verified against the payload hash at callback time (hash_verification_result stays not_applicable) | PASS | `{"approved":1,"hash_verification":["not_applicable"]}` |
| B-13 | Audit log and dead-letter sheet unavailable -> Audit Sink raises its last-resort Telegram alert; nothing is written to the audit log | PASS | `{"last_resort_alerts":2,"approval_card_still_sent":true,"note":"by design (canonized in Approval Gate v2.0.10/v2.0.11): audit failure does not block any return path; the request proceeds and the sink raises its alert"}` |
| B-14 | Tap for a request id that has no log row -> audited as row-not-found, nothing resumed or changed | PASS | `{"audit_for_request":["approval.callback.row_not_found"],"telegram":["sendMessage"]}` |
| B-15 | "Done" tapped on a reminder by a non-operator account -> refused and audited, queue row unchanged | PASS | `{"done":"","audit":["followup.done.invalid_signature"]}` |
| B-16 | "Done" tapped by the operator -> queue row marked done, audited | PASS | `{"done":"Yes","audit":["followup.done.processed"]}` |
