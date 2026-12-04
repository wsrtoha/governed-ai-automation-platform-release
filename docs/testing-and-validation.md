# Testing and Validation

## Validation levels used in this repository

| Level | Meaning | Status for the 22 workflows and the prototype |
|---|---|---|
| Exported | Taken from the build record's latest export | 24/24 + prototype |
| Sanitized | Script-based plus manual review | 24/24 + prototype |
| Syntax validated | Parses as JSON; all connections point to existing nodes | 24/24 + prototype |
| Structurally guarded | `tests/validate_workflows.js`, checks W-1..W-14 over every key and value (see SECURITY.md); each check proven by a negative control (`tests/guard_negative_controls.js`, 25/25). Runs in CI | 25/25 |
| Privacy scanned | `tests/privacy_scan.js` over every text file: emails outside reserved example domains, phone numbers outside the 555 range, non-loopback IPs, URL hosts outside an allow-list, home-directory paths, long numeric identifiers. Documented exceptions in the script; a self-test proves each pattern fires. Runs in CI. Names of people and organizations are checked outside the repository, because the list itself would leak | 0 findings |
| Import validated | Imported into a clean, isolated n8n 2.30.3 (CLI `import:workflow`, SQLite, no credentials) from the final package archive | 25/25 |
| Functionally tested (Code-node level) | Code-node logic executed outside n8n on synthetic data, including request-capture tests of what leaves the host | 8 workflows, 42 tests, all pass |
| Functionally tested (integration) | Whole workflows executed in a real, isolated n8n 2.30.3 with mocked external services (`demo/`) | 16 workflows in 4 demonstrations: A 14/14, B 17/17, C 19/19, D 50/50, in a loopback-only network namespace with negative egress probes; any FINDING fails the run |
| Production verified | Behavior observed in the live system | Operator records only; not reproducible from this repository |

## Running the tests

```
node tests/run_code_node_tests.js
```

Requirements: Node 20 or newer, no dependencies. The script reads the JavaScript of the Code nodes verbatim from the sanitized workflow files, gives it a minimal `$input`/`$()` runtime, and feeds it synthetic data. Covered cases:

| ID | Case |
|---|---|
| ACV-1 | Intact chain → PASS |
| ACV-2 | One edited field → FAIL |
| ACV-3 | Archive plus live segments intact → PASS across the seam |
| ACV-4 | Row lost at the seam → FAIL_STITCH |
| ACV-5 | Configured anchor missing → FAIL_ANCHOR_NOT_FOUND |
| ACV-6 | Anchor mode, intact tail → PASS_WITH_DEBT |
| AS-1 | Mixed batch → one response, correct accept/reject counts |
| AS-2 | Empty batch → surfaced as invalid, never silent |
| AS-3 | Legacy single event → still accepted |
| MK-1 | Contiguous 16-digit run → masked, length preserved, last 4 kept |
| MK-2 | 6-digit run → not masked (threshold is 7) |
| MK-3 | **Limitation:** digits separated by spaces → not masked |
| MK-4 | **Limitation:** dashed identifiers → not masked |
| MK-5 | Missing body → empty string, no crash |
| MK-6 | Safety-net redactor masks the body only; the subject line is not masked |
| EC-1 | Inquiry content gate runs before machine-sender suppression |
| EC-2 | Inquiry without a topic match → no task |
| EC-3 | Adverse credit notice with no amount or date → financial-signal override |
| EC-4 | Promotion carrying an amount stays suppressed (bucket containment) |
| EC-5 | Machine sender on an actionable bucket → suppressed |
| EC-6 | Human sender, high priority, active → task |
| PM-1 | Ping gap over 25 min → heartbeat-gap alert |
| PM-2 | Kill switch off → no alert |
| PM-3 | Alert within the last 2 h → suppressed |
| PM-4 | First window after monitor start → suppressed |
| PM-5 | Battery under 10% → low-battery alert |
| HB-1 | Verifier completed 2 days ago → no message |
| HB-2 | Last completion over 8 days ago → alert |
| HB-3 | Status missing → alert |
| LER-1 | First error of a workflow → send |
| LER-2 | Repeat inside the 15-min window → suppress, counter carried |
| LER-3 | Durable record built without a node name; message capped |
| DSC-1..5 | Document classifier: when the cloud matching call happens, and exactly which fields it carries |
| SMS-1 | SMS recall audit request carries the raw text and sender |

## Integration demonstrations

See [../demo/README.md](../demo/README.md) and the recorded results in `demo/results/`. Labels used there:
- **PASS:** expectation met.
- **FINDING:** the production logic does not meet a correct expectation. A defect in the system, reported for a fix; the export is kept identical to production.
- **LIMITATION:** a documented limit is demonstrated.
- **FAIL:** the demonstration is broken.

**Demonstration D – paper mail (50 steps).** Document Sensitivity Classifier, Bridge Sender, Bridge Reader and Bridge Purge, executed in n8n with mocked Paperless-ngx, Ollama, cloud matcher, Google Sheets, Google Tasks and Telegram. Positive: routine, bill, alias (D-1..D-4). Privacy boundary: full text only to the local model; no cloud matching call for sensitive letters; minimal queue rows for sensitive and keyword-locked letters; a known list without sensitive-only correspondents; generic title and no sender on the sheet, the task and the push; 7+ digit runs masked on `full` rows; fail-closed shaping of rows with a missing or unknown class at the Bridge Sender; no OCR-only text in any cloud request, Bridge row, task or push, with a self-tested leak detector (D-5..D-7, D-9, D-23, D-29, D-41..D-47; the six verification cases of the owner's privacy ruling). Negative: autopay rule, paid notice, existing correspondent, untrusted cloud answer (D-10..D-13). Failure handling: local model down, bad model output, cloud matcher down, Paperless write failure with retry, master switch, sheet outage, bounded batches, push retry, cap and durable report (D-14..D-27, D-31, D-32). Downstream: one task per row, exact task content, no duplicate on rerun, purge of completed tasks only (D-28..D-30, D-35, D-36). Configuration robustness: empty alias and sender-rule tables (D-38, D-39). Limitations: D-8 (no cloud matcher for sensitive letters, so an abbreviated sender can become a duplicate local correspondent), D-33 (at-least-once task creation), D-34 (poison row), D-37 (purge without row re-check). Follow-up ruling (D-49, D-50): the known list admitted correspondents with no documents, and a failed egress-record write was silent; FINDINGs against v1.13.4, fixed in v1.13.5. D-48 (the cloud matching call repeated once per egress-table row) was found against v1.13.3 and fixed in v1.13.4. Not exercised: OCR, real model quality, the real Google Tasks and Telegram services.

**Found and fixed.** The first run of Demonstration B (against Approval Callback Handler v2.5.6 and Approval Gate v2.0.13) recorded three FINDINGs: B-5 the callback operator check always passed, B-6 a replayed tap rewrote a decided log row, B-9b an unknown action type was not audited. They were found by an isolated demo of the sanitized exports, confirmed against production, fixed and live-checked by the operator the same day; a fourth instance (FollowUp Done Callback Handler) and an unreachable row-not-found path were fixed in the same change. The current run is against the fixed versions; those cases remain as regression checks (B-5, B-6, B-9b, B-14, B-15). The first run's results are kept in `demo/results/first-run/`.

**Found and fixed: Audit Chain Re-Chainer (Demo A, A-13 and A-14).** One run of A-8 failed. Instead of rerunning until green, the cause was traced: two rows stamped in the same millisecond. The Re-Chainer's guard treated timestamp + execution id + event type as unique, but its update node matched on `timestamp` only, as n8n's Sheets update does with the first matching column. The second row's hash landed in the first row and the next Verify reported a break. A second latent defect was found while confirming it: the guard's HALT alert read its flag from the wrong node and never fired. Both were confirmed in the n8n source (read in 2.30.3; production cloud runs 2.49.7) and by reproduction. Production data was checked read-only: no instance of the first defect from the current anchor. Re-Chainer v2.6 writes by row number after a pre-write identity check that fails loud if any target row changed (it narrows the window; it is not atomic), and reads the halt flag from the right node. It was deployed and live-checked by the operator the same day. A-4 now uses distinct timestamps; A-13 (same-millisecond pair) and A-14 (exact duplicate: halt plus alert) are regression checks. The control run against v2.5 records both as FINDINGs (`demo/results/first-run/`).

**Found and fixed: paper mail (Demo D).** The first Demo D runs recorded an impossible due date (2027-02-30) stored as a different real date (D-40, FINDING) and two configuration dependencies (D-38, D-39: an empty alias or sender-rule table ended the run). The same demo showed that titles and sender names of sensitive letters reached the operator's own cloud task list (D-9); the owner's privacy review ruled it a privacy-boundary gap and set the rule: a minimal field set for every letter that is not a confident financial or routine one, no cloud matching for those letters, and fail-closed enforcement at the egress point. The fixes were built and tested on a test instance against the superseded versions as controls, then deployed and live-checked by the operator (Document Sensitivity Classifier v1.13.3, Bridge Sender v1.2). Demo D now runs the six verification cases of the ruling (D-9, D-42..D-47) and keeps D-38..D-40 as regression checks. The same scenario run against v1.13.2 and v1.1 records 12 FINDINGs (`demo/results/first-run/`). Running it against the fixed version exposed a new defect, D-48 (one letter's cloud matching call repeated once per row of the new egress table), fixed in v1.13.4 and deployed by the operator. The owner's follow-up ruling then tightened two rules, checked as D-49 and D-50, FINDINGs against v1.13.4 and fixed in v1.13.5; all four fixes were deployed by the operator.
