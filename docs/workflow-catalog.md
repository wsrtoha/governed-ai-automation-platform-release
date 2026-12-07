# Workflow Catalog – 22 Representative Workflows and One Prototype

All JSON files in `workflows/` are **sanitized reference implementations** of real production exports: same nodes, same logic, same Code-node JavaScript, with identifiers, credentials and personal data replaced (see `SECURITY.md`).

Each file is the version held in the build record at the time of export (2026-12-03 for sections 1–5.3, 2026-12-04 for the rest). On 2026-12-03 the operator confirmed that production runs these versions for the first 12; the later additions are the versions listed as published in the 2026-12-03 inventory.

Common conventions:
- **Cloud** = managed n8n instance. **Local** = self-hosted n8n on the Docker stack.
- **Master Switch gate** = the first node reads the global kill switch and halts when it is off.
- **Audit emit** = an event is sent to the central Audit Sink and becomes part of the hash-chained log.
- **Maturity** – see `docs/maturity-matrix.md` for the scale.

---

## 1. Ingestion and classification

### 1.1 Email Classification (v3.18, cloud, 44 nodes)
`workflows/ingestion-classification/P12_Email_Classification_v3_18.sanitized.json`

- **Purpose.** Classify newly ingested email into a strict 19-value bucket enum. Derive priority, whether a task or draft is needed, and who moves next. Feed the operator's action queues.
- **Trigger.** Scheduled every 2 hours during the day. A settle window skips mail younger than 5 minutes.
- **Inputs / outputs.**
  - In: the Ingest Log (written by a separate ingest workflow) and Gmail message metadata.
  - Out: Classification Log rows, ingest status updates, Gmail labels, audit events, Telegram alarms.
- **Decision logic, in order:**
  1. Two switches: a per-module switch and the global Master Switch.
  2. Deterministic sender rules, first match wins: `SKIP`, `CREATE_TASK_DIRECT`, `ESCALATE_TO_LLM`.
  3. An LLM classification via an Information Extractor with a strict output schema (`gpt-5-mini`).
  4. Deterministic Stage 1 and Stage 2 derivation. Machine-sender suppression is overridden by a content gate for specific categories; a financial-signal override keeps money-related mail from being suppressed. **Public-copy change:** production gates one category on a personal topic list. This copy replaces it with a synthetic business-priority rule (`Inquiry` bucket, commercial and service topics) with the same structure, ordering and reason-code shape. Tests EC-1..EC-6 cover the ordering.
  5. A **review by a second provider** (Anthropic) of the rows that the first stage decided need no task.
  6. A **safety net** for rule-skipped mail: a cheap binary recheck that can promote it back into the AI track.
- **AI usage.**
  - `gpt-5-mini` for classification and recheck.
  - Claude Sonnet for the audit.
  - Every model output is parsed defensively; unknown enum values fail toward a safe default.
- **Security controls.**
  - Partial data minimization: length-preserving masking of contiguous 7+ digit runs before text reaches an external model. It is not anonymization (see tests MK-1..MK-6).
  - The same mask is applied to audit reasoning before it enters the audit log.
- **Failure handling.**
  - API errors take the regular output and are recorded.
  - An audit verdict of "should have been a task" raises a Telegram alarm.
  - v3.18 batches audit events into one webhook call to cut cloud executions.
- **Human approval.** None needed: the workflow only labels mail and writes rows; it takes no outbound actions.
- **Maturity.** Production; many versions iterated in production.
- **Public-safe demonstration.** Import it into an isolated instance and inspect the routing. A run requires test Sheets, Gmail and API credentials.

### 1.2 Commitments Extraction (v1.20, cloud, 25 nodes)
`workflows/ingestion-classification/P12_Commitments_Extraction_v1_20.sanitized.json`

- **Purpose.** Find concrete promises and requests in inbound and outbound email ("I will send the contract", "please confirm the terms") so that follow-ups are not lost.
- **Trigger.** Daily, gated by the Master Switch.
- **Pipeline.**
  1. Merge inbound-queue and sent-mail candidates.
  2. Deduplicate against a scan log and cap the batch.
  3. Fetch the body defensively. The v1.17 fix uses parsed text instead of raw MIME to stop out-of-memory failures.
  4. Mask contiguous digit runs (partial minimization) before the text leaves the system.
- **Extraction and review.**
  - **Extraction:** `gpt-5.4-nano` produces a structured candidate list and a confidence band. The HTTP node keeps an older label, "gpt-5-mini Extract"; the model is set in the request body.
  - **Verification:** Claude Sonnet reviews each email that produced candidates and returns KEEP or REJECT per commitment.
  - The verification prompt holds explicit rules on direction, programme announcements and past-tense statements. Its few-shot examples are synthetic in this repository.
- **Outputs.** Commitment rows and scan-log rows. Extraction failures go to a Telegram alert, truncated by code points so that emoji cannot produce invalid UTF-8.
- **Maturity.** Production.

---

## 2. Privacy-aware local processing

### 2.1 Document Sensitivity Classifier (v1.13.5, local, 48 nodes)
`workflows/privacy-local/P12_Document_Sensitivity_Classifier_v1_13_5.sanitized.json`

- **Purpose.** Classify scanned paper mail in the self-hosted document system (Paperless-ngx). Tag it, name the document and correspondent, and detect obligations such as due dates and amounts.
- **Trigger.** Every 6 minutes; one document per run. The duty cycle is chosen for a thermally limited host.
- **Privacy design.**
  - A **deterministic keyword short-circuit** decides the sensitive classes (medical, legal, immigration and similar). In that path, the code comments state that the class is decided deterministically and the LLM is used only to extract the title and correspondent.
  - Title and correspondent extraction runs on the **local LLM** (Ollama, Qwen 2.5 7B), so document text does not leave the host.
  - Every document gets an **egress class**: `full` only for a confident FINANCIAL or ROUTINE letter with no medical or legal keyword hit; `generic` for everything else (medical, legal, keyword lock, ambiguous or low confidence, invalid category, model failure). It is stored per document in a local table.
  - A cloud model (`gpt-5.4-nano`) is called only to match a correspondent name, only for `full` letters, and only when the sender was extracted, no local layer matched it and the document has no correspondent yet. It receives a one-sentence description written by the local model, 1–3 candidate sender names and the known list reduced to correspondents with at least one `full` document (if that list cannot be read, it is empty). It never receives the document text or title. Tests DSC-1..DSC-7 capture the exact request and the class rules.
- **Fail-safes.** An Ollama error or unparseable output falls to a fail-safe classification, never to "routine". Invalid categories fall back the same way.
- **Egress.**
  - Obligations are written to a local PostgreSQL queue, gated by the Master Switch and per-correspondent sender rules. A `generic` obligation is queued with the title "Sensitive document - see Paperless #<id>" and no sender; the model's title and sender stay in Paperless.
  - Apart from the correspondent-matching call above, nothing leaves this workflow for the cloud; obligations reach the cloud layer only through Bridge Sender.
- **Audit.** A durable local audit row is written to PostgreSQL for every autoname decision (hashes of titles and sender, not plaintext).
- **Demonstrated (Demo D):** positive, negative and failure paths and the exact content of every cloud request, on synthetic documents with mocked Paperless and models. **Found and fixed in v1.13.3:** an impossible due date (2027-02-30) was stored as a different real date (D-40); an empty alias or sender-rule table ended the run (D-38, D-39); titles and sender names of sensitive letters reached the operator's cloud task list (D-9, ruled a privacy-boundary gap). Trade-off shown: an abbreviated sender of a sensitive letter is no longer sent to the cloud matcher and can become a duplicate local correspondent (D-8). **Found and fixed in v1.13.4:** the cloud matching call for one letter was repeated once per row of the local egress table (D-48). **Found and fixed in v1.13.5** (owner's follow-up ruling): the known list admitted correspondents with no documents (D-49); a failed egress-record write was silent (D-50); it now writes a local error report (doc_id and node, no title or sender) and sends a local alert, and the letter still finishes.
- **Maturity.** Production on the local stack.

### 2.2 Bridge Sender (v1.2, local, 7 nodes)
`workflows/privacy-local/P12_Bridge_Sender_v1_2.sanitized.json`

- **Purpose.** The only path from the local stack to the cloud for document obligations. It sends a minimal field set (type, due date, amount, correspondent, title) to a cloud sheet, which the Bridge Reader (6.3) turns into Google Tasks; legal and tax obligations also get a Telegram push. No reminders are created.
- **Trigger.** Every 30 minutes, gated by the Master Switch (PostgreSQL).
- **Egress allowlist (enforced here, independently of the classifier).** Only rows with egress class `full` leave with title and sender, and every 7+ digit run in them is masked to its last four digits (length preserved; on a mask error the row leaves generic). Rows with a missing, `generic` or unknown class leave as type, due date, amount and the generic title, with no sender (fail closed). Tests BS-1, BS-2; Demo D-45..D-47.
- **Design.** Parameterized SQL only (`$1`). Batches are bounded (`LIMIT 10`). Each row is marked sent through item matching, which prevents a duplicate storm on partial failure.
- **Demonstrated (Demo D):** exact outbound columns, idempotent rerun, rows kept unsent when the sheet is down and sent exactly once on recovery, batches of 10, master switch.
- **Maturity.** Production; verified end to end with a real document.

### 2.3 SMS Intake (v1.13, local, 21 nodes)
`workflows/privacy-local/P12_SMS_Intake_v1_13.sanitized.json`

- **Purpose.** Receive SMS forwarded by an app on the operator's phone and store it for local processing.
- **Trigger.** Webhook, reachable only over the private overlay network.
- **Decision logic, in order:**
  1. Local kill switch (PostgreSQL). Disabled → HTTP 503.
  2. Authentication: the request must carry the operator's overlay identity header. Otherwise → 401.
  3. Wrong event type → 200, ignored.
  4. Deterministic filter: a canary recognizer first (sender **and** token shape must both match, fail-closed), then one-time-code and noise rules.
  5. Kept messages are stored with **parameterized SQL**. One-time codes are stored for a short audit window only; drop telemetry stores counts and lengths, not the text.
- **Failure handling.** Storage errors are recorded as metadata and answered with 503 so the sender retries; the first storage failure raises a Telegram alert.
- **Maturity.** Production.

### 2.4 SMS Processor (v1.6.2, local, 18 nodes)
`workflows/privacy-local/P12_SMS_Processor_v1_6_2.sanitized.json`

- **Purpose.** Extract obligations (bills, appointments, deadlines, deliveries) from stored SMS.
- **Trigger.** Every 10 minutes; local kill switch first.
- **Retention, every run:** message text is erased after 7 days (noise) or 30 days (all others); one-time-code text after its audit or 48 hours at most; drop-log rows are deleted after 30 days; unprocessed rows older than 30 days are flagged, not deleted.
- **AI usage.**
  - **Local:** Qwen 2.5 7B on Ollama extracts the obligation from a prompt anchored to the SMS received date; the output is validated in code (allowed types, real dates).
  - **Cloud, optional (flag):** `gpt-5.4-nano` audits the result for **recall**. It receives the **raw SMS text and sender** plus the local decisions, labeled as possibly wrong. This is a deliberate trade-off: SMS text leaves the host when the audit is on, because a missed obligation costs more than the exposure of a short message.
- **Merge rule.** The local result stays primary. An obligation found only by the auditor promotes the row (`nano_recall`); disagreement never drops a row. Writes are parameterized.
- **Maturity.** Production.

---

## 3. Human approval and operator control

### 3.1 Approval Gate (v2.0.14, cloud, 30 nodes)
`workflows/human-approval/P12_Approval_Gate_v2_0_14.sanitized.json`

- **Purpose.** A reusable sub-workflow that any workflow calls before an action with external consequences.
- **Flow.**
  1. Check the Master Switch, then look up the action's tier in a config table.
  2. **Tier 0:** bypass, audited.
  3. **Tier 1:**
     - compute a SHA-256 payload hash;
     - write a pending row;
     - send a Telegram approve/reject message;
     - **wait** with a timeout that depends on business hours.
  4. **Higher tiers:** blocked as not implemented.
- **Decisions returned to the caller:** `APPROVED`, `REJECTED`, `TIMEOUT`, `OVERRIDE`, `BLOCKED_*`, `BYPASSED_TIER_0`. Decisions are audited through the Audit Sink.
- **Failure handling.** If the config is unreadable, the gate returns `BLOCKED_GATE_DOWN`; it fails closed.
- **Fixed in v2.0.14 (found by an isolated demo of the sanitized exports, confirmed against production, fixed and live-checked by the operator the same day):** in v2.0.13 an action type with no config row made the lookup return no items, so the execution ended silently: no approval, but no audit record (Demo B-9b). v2.0.14 sets "Always Output Data" on the lookup; the block is now audited.
- **By design:** when the audit log is unwritable the gate still sends the approval card and the Audit Sink raises its last-resort alert (Demo B-13). Audit failure does not block any return path; this was decided in v2.0.10/v2.0.11.
- **Known gap.** The payload hash is stored at request time, but it is not re-verified at callback time. This is deferred and documented, low severity under the single-user threat model.
- **Maturity.** Production mechanism, but **low real-world use**: the operator rarely engaged with pull-based approval prompts. That evidence shaped later design toward push-based, zero-interaction summaries; see `docs/human-in-the-loop.md`.

### 3.2 Approval Callback Handler (v2.5.7, cloud, 21 nodes)
`workflows/human-approval/P12_Approval_Callback_Handler_v2_5_7.sanitized.json`

- **Purpose.** Process Telegram button callbacks and resume the waiting Approval Gate execution.
- **Controls.**
  - Only the operator's account is accepted, and every invalid sender is audited.
  - A callback for a row that is no longer pending is audited as a replay and ignored.
  - With several revisions, the latest pending row wins.
- **Fixed in v2.5.7 (found by an isolated demo of the sanitized exports, confirmed against production, fixed and live-checked by the operator the same day).** In every version since v2.5.2, the IF nodes "Is Operator?", "Was Row Found?" and "Is Status Pending?" stored their conditions as a bare list instead of the IF v2 object, and n8n evaluates that as always true. Demo B showed a tap from another account approving a request (B-5) and a replayed tap rewriting a decided log row (B-6). Master Switch Control checks the operator only for typed commands, so these handler checks were the only gate for button taps. In practice the buttons appear only in the operator's private chat. v2.5.7 rebuilds the three nodes and makes the row-not-found audit path reachable (B-14). Connections and all other nodes are unchanged.
- **Maturity.** Production.

### 3.3 Master Switch Control (v4.4, cloud, 29 nodes)
`workflows/human-approval/P12_Master_Switch_Control_v4_4.sanitized.json`

- **Purpose.** The operator's control plane over Telegram:
  - `/killswitch on|off` and `/status`;
  - `/verify_chain`, which runs Audit Chain Verify on demand;
  - routing of approval callbacks and draft-reply revisions.
- **Controls.** Unauthorized users get a refusal. Toggle events are audited, and v4.4 makes those audits durable even when the audit sink is down.
- **Scope note.** The cloud kill switch does not reach the local stack (there is no inbound path by design). The local stack has its own PostgreSQL switch.
- **Maturity.** Production.


### 3.4 FollowUp Done Callback Handler (v1.5, cloud, 12 nodes)
`workflows/human-approval/P12_FollowUp_Done_Callback_Handler_v1_5.sanitized.json`

- **Purpose.** Handle the "Done" button on follow-up reminders: mark the queue row done, edit the message, audit.
- **Controls.** Operator-only; a foreign tap is refused and audited as `followup.done.invalid_signature`. If the audit sink is unreachable, the audit failure is recorded durably instead of vanishing.
- **Fixed in v1.5.** The same IF defect as the Approval Callback Handler (since v1.1), found by a scan of 282 archived exports after Demo B. Demo B-15 and B-16 cover the fixed behaviour.
- **Maturity.** Production.
---

## 4. Audit and governance

### 4.1 Audit Sink (v1.5, cloud, 12 nodes)
`workflows/audit-governance/P12_Audit_Sink_v1_5.sanitized.json`

- **Purpose.** A single authenticated webhook (header auth) through which every workflow writes audit events.
- **Design.**
  - Schema validation: required fields, severity enum.
  - Invalid events go to a dead-letter tab.
  - A last-resort Telegram alert fires if both writes fail.
  - Exactly one HTTP response per request.
  - **v1.5 batch intake:** a caller may send `{"events":[...]}` and pay for one execution. This cut more than half of the sink's monthly executions, according to the code comment.
- **Tested here.** `tests/run_code_node_tests.js` AS-1..AS-3.
- **Maturity.** Production.

### 4.2 Audit Chain Verify (v2.1.9, cloud, 17 nodes)
`workflows/audit-governance/P12_Audit_Chain_Verify_v2_1_9.sanitized.json`

- **Purpose.** Recompute the SHA-256-derived hash chain (truncated to 16 hex characters) over the archived and live audit log segments, and alarm on any break. It detects edits to individual rows; without an external trusted anchor it cannot detect a rewrite of the whole chain.
- **Trigger.** Weekly, on demand (`/verify_chain`), or called by another workflow.
- **Result types:**
  - `PASS` and `PASS_WITH_DEBT` (anchor mode);
  - `FAIL` and `FAIL_POST_ANCHOR`;
  - `FAIL_STITCH`, a break exactly at the archive/live seam;
  - `FAIL_ARCHIVE_TRUNCATED`;
  - `FAIL_ANCHOR_NOT_FOUND`.
- **Notable fix.** Google Sheets reformatted some hex hashes (`<digits>e<digits>`) into scientific notation. The walker treats a numeric-equal value as a transport corruption, not tampering, and says so in the report.
- **Tested here.** ACV-1..ACV-6, run against the real Code-node logic.
- **Maturity.** Production.

### 4.3 Audit Chain Re-Chainer (v2.6, cloud, 19 nodes)
`workflows/audit-governance/P12_Audit_Chain_Re-Chainer_v2_6.sanitized.json`

- **Purpose.** Extend the hash chain over newly appended audit rows.
- **Design.**
  - Scheduled several times a day, plus manual runs; Master Switch gate first.
  - A lock with a 10-minute TTL prevents two runs from chaining at once.
  - Self-locating: the seed is the last row that already carries a hash, so no pointer can drift.
  - Work is bounded to the unhashed tail.
  - **Collision guard:** if two rows in the tail share the composite key (timestamp + execution id + event type), it writes the clean prefix and halts at that row instead of guessing.
  - Hashes are written as raw values, so the spreadsheet cannot reformat them (see the scientific-notation case in Audit Chain Verify).
  - **Pre-write identity check (v2.6):** the tail is read again right before the write; every target row must still carry the timestamp, execution id and event type that were hashed, and no hash. Otherwise nothing is written and the run fails loud. This matters because hashes are written by row number, and the archiver removes rows from the top. The check narrows the window but is not atomic: a change between the re-read and the update is still possible.
- **Fixed in v2.6 (found by an isolated demo, confirmed in the n8n source and by reproduction, production data checked read-only with no instance found from the current anchor, deployed and live-checked the same day).** In v2.5 the hash write matched rows on `timestamp` only (n8n uses the first matching column; read in the 2.30.3 source, production cloud runs 2.49.7), so two rows stamped in the same millisecond were mis-hashed and the next Verify reported a break (Demo A-13). The guard's HALT alert also never fired, because it read its flag from the output of the status write (A-14). v2.6 writes by row number after the identity check and reads the halt flag from the status item.
- **Maturity.** Production.

### 4.4 Audit Verify Heartbeat (v1.2, cloud, 4 nodes)
`workflows/audit-governance/P12_Audit_Verify_Heartbeat_v1_2.sanitized.json`

- **Purpose.** A dead-man's switch for the verifier itself.
- **Design.** Once a day it reads the verifier's last completion timestamp. Older than 8 days, missing or unparseable → Telegram alert. A healthy state sends nothing.
- **Tests.** HB-1..HB-3.
- **Maturity.** Production.

---

## 5. Monitoring and recovery

### 5.1 SMS Channel Watchdog (v1.6, cloud, 7 nodes)
`workflows/monitoring-recovery/P12_SMS_Channel_Watchdog_v1_6.sanitized.json`

- **Purpose.** Watch the self-hosted host and the SMS path from the cloud. It reads an hourly beacon written by the local stack and alerts when the host, the phone gateway or the daily canary test goes silent.
- **Design.**
  - Alert text names the failed object (the host, the phone), the outage duration and the action to take.
  - Anti-spam marks are committed only **after** Telegram confirms delivery.
  - A failed beacon read is reported as blindness, never as "all good".
- **Evidence.** It fired correctly throughout a real three-day host outage and sent a recovery notice at the real end of the outage (code comment and operator records).
- **Maturity.** Production.

### 5.2 Error Notifications (v1.5, cloud, 15 nodes)
`workflows/monitoring-recovery/P12_Error_Notifications_v1_5.sanitized.json`

- **Purpose.** The n8n error workflow for the cloud instance.
- **Design.**
  - **Durable first:** the error record is written before any alert is attempted.
  - Anti-spam state lives in a sheet instead of workflow static data, so it survives restarts and can be tested by hand.
  - A separate off-ramp switch exists, distinct from the Master Switch, and fails open.
- **Maturity.** Production.

### 5.3 Message Bus Monitor (v0.3.3, local, 18 nodes)
`workflows/monitoring-recovery/P12_Message_Bus_Monitor_v0_3_3.sanitized.json`

- **Purpose.** Watch a file-based message bus that several AI assistants use to coordinate (one shared drive folder per recipient).
- **Design.**
  - Every 15 minutes, a paginated Drive listing feeds a PostgreSQL ledger. Messages are classified as request, response, exception or nonconforming, and responses are linked to requests.
  - Once an hour, a health report JSON is written for a coordinating assistant to act on.
- **Safety.**
  - Read-only.
  - The archive move and the Telegram node are deliberately disabled.
  - A dry-run manifest records what *would* be moved.
- **Maturity.** Production, read-only mode.

### 5.4 Ping Intake (v1.0.1, local, 3 nodes)
`workflows/monitoring-recovery/P12_Ping_Intake_v1_0_1.sanitized.json`

- **Purpose.** Receive a liveness ping from the operator's phone every 10 minutes (battery, charging, connection, app version).
- **Design.** Webhook over the private overlay network; the overlay identity header must match the operator. Values are typed in code and written by a **parameterized** upsert into a single-row status table, so phone-supplied text never reaches SQL.
- **Kill switch.** Deliberately **not** gated: telemetry keeps flowing while work is paused.
- **Maturity.** Production.

### 5.5 Ping Monitor (v1.0.2, local, 6 nodes)
`workflows/monitoring-recovery/P12_Ping_Monitor_v1_0_2.sanitized.json`

- **Purpose.** Detect a silent phone channel.
- **Design.** Every 10 minutes, behind the local kill switch. Alerts when no ping has arrived for more than 25 minutes or the battery is under 10%. The first window after the monitor starts is suppressed, and at most one alert goes out every 2 hours.
- **Known limit, stated in the alert itself:** from the host it cannot tell an unreachable phone from a restarted stack.
- **Tests.** PM-1..PM-5.
- **Maturity.** Production.

### 5.6 Local Error Reporter (v1.4, local, 16 nodes)
`workflows/monitoring-recovery/P12_Local_Error_Reporter_v1_4.sanitized.json`

- **Purpose.** The error workflow for the self-hosted stack.
- **Design – durable first.**
  1. An off-ramp flag can disable the reporter without editing workflows.
  2. Every error is **written to PostgreSQL first**, with disposition `pending`.
  3. Then a per-workflow 15-minute window decides: send a Telegram alert, or increment a suppressed counter.
  4. The stored record is marked `alerted` or `suppressed`, so nothing is lost when alerts are throttled.
- **Tests.** LER-1..LER-3.
- **Maturity.** Production.

---

## 6. Integration and sync

### 6.1 Task Sync (v1.9.16, cloud, 24 nodes)
`workflows/integration-sync/P12_Task_Sync_v1_9_16.sanitized.json`

- **Purpose.** Turn approved queue rows into Google Tasks.
- **Decision logic.**
  1. Master Switch gate.
  2. Eligible rows: no task yet, not done, task requested, and no approval already in flight. The in-flight marker has a 28-hour TTL, longer than the longest Approval Gate timeout.
  3. Rows are marked pending **before** the approval call, so a parallel run cannot request twice.
  4. Each row goes through the **Approval Gate**. Approved → the task is created and its ID written back. Rejected or timed out → the row is updated and audited.
- **Maturity.** Production.

### 6.2 Task Completion Sync (v8.4.7, cloud, 16 nodes)
`workflows/integration-sync/P12_Task_Completion_Sync_v8_4_7.sanitized.json`

- **Purpose.** Carry task completion back from Google Tasks to the operator queue.
- **Design.** Tasks with no matching queue row ("orphans") are audited **once**, with an idempotency marker. A live defect where an upsert resurrected archived rows every cycle was fixed by emitting sync rows only for keys still present in the queue.
- **Maturity.** Production.

### 6.3 Bridge Reader (v1.4, cloud, 12 nodes)
`workflows/integration-sync/P12_Bridge_Reader_v1_4.sanitized.json`

- **Purpose.** Turn new Bridge sheet rows (paper-mail obligations) into Google Tasks. Every 2 hours.
- **Design.** Each `new` row gets one task, created **directly** (no Approval Gate, no Task Sync). Title: type, document title, amount, an OVERDUE flag; notes: sender, due date, `Bridge event <id>, doc <id>.` Legal and tax obligations also get a Telegram push. A failed push marks the row `push_failed:N` and is retried each run without recreating the task; after 6 attempts the row becomes `push_abandoned` and a durable row goes to `_ErrorReports`.
- **Demonstrated (Demo D):** one task per row, exact task content, no duplicate on rerun, push retry and recovery, the cap and the durable report (D-28..D-32). Limits shown: a failed status update after the task was created leads to a second task on the next run, so delivery is at-least-once (D-33). One hand-edited row with an unparseable date fails the whole run until it is fixed (D-34).
- **Maturity.** Production.

### 6.4 Bridge Purge (v1.1, cloud, 5 nodes)
`workflows/integration-sync/P12_Bridge_Purge_v1_1.sanitized.json`

- **Purpose.** Remove `processed` Bridge rows once their Google Task is completed or deleted. Daily.
- **Design.** Matches a task by the exact marker `Bridge event <id>,` in its notes (the comma prevents event 1 matching event 11) and deletes rows bottom-up. Rows in any other status, including `push_abandoned`, stay for a human.
- **Demonstrated (Demo D):** exact rows deleted, marker precision, abandoned and pending rows kept, idempotent rerun (D-35, D-36). Limit shown: rows are deleted by the row numbers read at the start, with no re-check; if someone deletes a row in between, the row below the intended one is deleted (D-37). The task list is fetched once per sheet row, so API calls grow with the backlog.
- **Maturity.** Production.

---

## 7. Prototype demo

### 7.1 SHOWCASE – SMS Obligation Extractor v3 (local, 25 nodes)
`workflows/demo-prototype/SHOWCASE_SMS_Extractor_v3.sanitized.json`

- **Status: PROTOTYPE. It has never run in production.** It was assembled from the logic of SMS Intake and SMS Processor (2.3, 2.4) so that the pipeline can be shown as one workflow with annotated sections: control, local AI, second-model cloud audit, reconciliation, privacy and retention.
- **Use it** to walk through the design. **Cite the production pair** as evidence of what runs.
- **Not executed** in this repository.
