# Demo B – governed human authorization: results

Run 2026-12-04T01:51:57.269Z – 2026-12-04T01:53:12.352Z, n8n 2.30.3. **11/14 expectations met, 3 finding(s), 0 failure(s).**

Real n8n executions of the production Approval Gate, Approval Callback Handler, Master Switch Control and Audit Sink (demo copies: credentials and sheet ids swapped, logic unchanged). Telegram and Google Sheets are local mocks; operator taps are simulated Telegram updates. The approval request is started by a clearly labelled harness workflow.

| ID | Expectation | Result | Observed |
|---|---|---|---|
| B-1 | Tier 1 request -> pending log row with payload hash and resume URL, Telegram card with approve/reject/override, audit event | PASS | `{"status":"pending","hash_len":64,"buttons":["approve","reject","override"],"audit":["approval.config.timeout_override","approval.requested"]}` |
| B-2 | Operator taps Approve -> callback handler resumes the waiting gate; log approved, message updated, decision audited | PASS | `{"status":"approved","approver":"Operator","telegram":["editMessageText",""],"audit":["approval.callback.processed","approval.granted"]}` |
| B-3 | Operator taps Reject -> log rejected, rejection audited | PASS | `{"status":"rejected","audit":["approval.callback.processed","approval.rejected"]}` |
| B-4 | No answer within the configured 5 s timeout -> log timed_out, timeout audited (fails closed: no approval) | PASS | `{"status":"timed_out","audit":["approval.config.timeout_override","approval.requested","approval.timeout"]}` |
| B-5 | Approve tapped by a non-operator account -> refused and audited, request stays pending | FINDING | `{"status":"approved","audit":["approval.requested","approval.callback.processed","approval.granted"]}` |
| B-6 | Replayed Approve on an already decided request -> no state change (no-op) | FINDING | `{"row_unchanged":false,"changed_fields":["decision_timestamp"],"gate_resumed_again":false,"audit":[],"telegram":["editMessageText",""]}` |
| B-7 | Tier 0 action -> audited bypass, no Telegram card, no log row | PASS | `{"audit":["approval.bypassed.tier_0"],"telegram":[],"log_row":false}` |
| B-8 | Tier 2 action (not implemented) -> blocked and audited, no Telegram card | PASS | `{"audit":["approval.blocked.tier_not_implemented"],"telegram":[],"log_row":false}` |
| B-9a | Unknown action type (no config row) -> fails closed: no Telegram card, no approval | PASS | `{"telegram":[],"log_row":false}` |
| B-9b | Unknown action type -> the block is audited | FINDING | `{"audit":[]}` |
| B-10 | /killswitch off from the operator -> switch OFF, toggle audited; the next approval request is blocked before any card; /killswitch on restores | PASS | `{"off":true,"toggle_audit":["master_switch.toggled_off"],"blocked_request_audit":["approval.blocked.kill_switch","master_switch.toggled_on"],"on":true}` |
| B-11 | /killswitch off from a foreign chat -> refused, switch unchanged, refusal reported | PASS | `{"switch":"ON","telegram":["⚠️ Unauthorized command attempt from cha"]}` |
| B-12 | LIMITATION: approvals are not re-verified against the payload hash at callback time (hash_verification_result stays not_applicable) | PASS | `{"approved":2,"hash_verification":["not_applicable"]}` |
| B-13 | Audit log and dead-letter sheet unavailable -> Audit Sink raises its last-resort Telegram alert; nothing is written to the audit log | PASS | `{"last_resort_alerts":2,"approval_card_still_sent":true,"note":"observed: the gate does not stop when its audit call fails; the request proceeds with an alert"}` |

## Findings (defects in the system under test)

- **B-5:** The "Is Operator?" IF node in Approval Callback Handler v2.5.6 stores its conditions as a bare list instead of the IF v2 {conditions, combinator} object; n8n evaluates an empty condition set as true, so callbacks from any account pass. In practice the buttons are only visible in the operator's private chat with the bot, which limits exposure. Fix requested for production.
- **B-6:** In Approval Callback Handler v2.5.6 the "Was Row Found?" and "Is Status Pending?" IF nodes have the same malformed conditions and always pass, so a replayed tap rewrites the decided log row (decision fields) before the correctly built "Already Decided?" guard stops the second resume. The gate is not resumed twice, but the Approval_Log row no longer records the original decision. Fix requested for production.
- **B-9b:** When the action type has no row in Approval_Config, the Google Sheets lookup in Approval Gate v2.0.13 returns no items and the execution ends there: "Was Config Found?" and its audit/BLOCKED_GATE_DOWN branch never run. The request fails closed but leaves no audit record and returns nothing to the caller. Fix: enable "Always Output Data" on "Lookup Approval Config". Fix requested for production.
