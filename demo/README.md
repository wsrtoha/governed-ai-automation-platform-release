# Isolated demonstrations

Four scenarios run the **production workflows from `workflows/`** in a real, isolated n8n 2.30.3. External services are mocked, and every result is recorded in [results/](results/).

| Demo | Production workflows executed | Result (last recorded run) |
|---|---|---|
| **A – audit integrity** | Audit Sink, Audit Chain Re-Chainer, Audit Chain Verify | 14/14 met against Re-Chainer v2.6 ([results](results/demo_a_results.md)); control against v2.5: 2 findings ([control](results/first-run/demo_a_results_rechainer_v2_5.md)) |
| **B – governed human authorization** | Approval Gate, Approval Callback Handler, FollowUp Done Callback Handler, Master Switch Control, Audit Sink | 17/17 met against the fixed versions ([results](results/demo_b_results.md)); first run: 3 findings ([first run](results/first-run/demo_b_results.md)) |
| **C – local reliability and hybrid AI** | Ping Intake, Ping Monitor, Local Error Reporter, SMS Intake, SMS Processor | 19/19 met ([results](results/demo_c_results.md)) |
| **D – privacy-aware document processing** | Document Sensitivity Classifier, Bridge Sender, Bridge Reader, Bridge Purge | 50/50 met against Classifier v1.13.5 and Bridge Sender v1.2 ([results](results/demo_d_results.md), exact cloud payloads in [demo_d_outbound.json](results/demo_d_outbound.json)); control against v1.13.2 and v1.1: 12 findings ([control](results/first-run/demo_d_results_dsc_v1_13_2.md)) |
| Network isolation | – | loopback-only network namespace; DNS, direct TCP, no-proxy HTTPS and the original outbound proxy all blocked; mocks reachable ([network_isolation.json](results/network_isolation.json)) |
| Egress accounting | – | every request the mocks received was addressed to a mocked host ([egress_check.json](results/egress_check.json)) |

## Found and fixed

The first run of Demo B, against Approval Callback Handler v2.5.6 and Approval Gate v2.0.13, recorded three FINDINGs:
- a tap from another account approved a request;
- a replayed tap rewrote a decided log row;
- an unknown action type left no audit record.

They were confirmed against the production export, and a scan of 282 archived exports found the same IF defect in the FollowUp Done Callback Handler. All were fixed and live-checked by the operator the same day (Callback Handler v2.5.7, Gate v2.0.14, FollowUp Done Callback Handler v1.5). The current run uses the fixed versions and keeps those cases as regression checks. A regression is reported as FINDING, not hidden.

The same happened with the Audit Chain Re-Chainer: A-13 (two rows with the same timestamp were mis-hashed) and A-14 (the halt alert never fired) were FINDINGs against v2.5, confirmed by 12.03, and fixed in v2.6. Production data was checked read-only; the first defect had never triggered.

And with paper mail: an impossible due date stored as a different real date (D-40), an empty alias or sender-rule table ending the classifier run (D-38, D-39), and titles and sender names of sensitive letters reaching the operator's own cloud task list (D-9, ruled a privacy-boundary gap by the owner's privacy review). Fixed in Classifier v1.13.3 and Bridge Sender v1.2, deployed and live-checked by the operator. The control run of the current scenario against v1.13.2 and v1.1 records 12 FINDINGs (D-41 among them: sender names of sensitive letters were in cloud requests) and 1 FAIL: D-8, because the old version resolved the abbreviated sender through the cloud matcher, which the step no longer expects ([control](results/first-run/demo_d_results_dsc_v1_13_2.md)).

## Demo D – paper mail

Synthetic letters (a water bill, a property-tax notice by alias, a lab-results letter, a medical invoice, a court notice, an autopay bill, a paid notice and others) are placed in a mocked Paperless-ngx inbox one at a time. The real Document Sensitivity Classifier picks each one up, classifies and names it, matches the sender and queues actionable obligations in PostgreSQL. The real Bridge Sender moves the queue to the cloud Bridge sheet; the real Bridge Reader turns each row into a Google Task (legal and tax: also a Telegram push); the real Bridge Purge removes rows whose task is completed. Diagram: [../architecture/document-pipeline.mmd](../architecture/document-pipeline.mmd).

| Executed for real | Mocked | Not exercised |
|---|---|---|
| Classifier logic: master switch, keyword lock, fail-safes, egress class, four local matching layers, cloud-match trigger and result guard, obligation gate, sender rules, local audit | Paperless-ngx REST (token auth and CSRF checked), with synthetic text standing in for OCR output | Scanner, Paperless ingestion and **OCR** |
| Bridge Sender: master switch, egress allowlist with fail-closed default and digit mask, parameterized SQL, bounded batches, mark-sent after a successful append | Ollama/Qwen and the gpt-5.4-nano matcher: **canned answers** per document | Real model quality |
| Bridge Reader and Bridge Purge: task creation, push retry with cap and durable report, purge by exact marker | Google Sheets, Google Tasks and Telegram APIs | The real Google and Telegram services |
| PostgreSQL queue and audit tables (throwaway instance, schema reconstructed from the workflow SQL) | | |

What the run proves:
- **Positive paths:** routine letter named and filed; bill and tax notice queued; alias resolved without any cloud call; one Google Task per obligation with the exact title and notes; completed tasks purged.
- **Privacy boundary (the six verification cases of the owner's privacy ruling):** the full text reaches only the local model; sensitive and keyword-locked letters get no cloud matching call and leave only as type, due date, amount and "Sensitive document - see Paperless #<id>" on the sheet, the task and the push (D-6, D-9, D-43, D-45, D-46); a routine bill keeps its title and sender, with 7+ digit runs masked (D-42, D-45); the Bridge Sender shapes rows with a missing or unknown class as generic on its own (D-47); the cloud matcher's known list leaves out correspondents seen only on sensitive letters (D-44); each cloud matching call has the fixed shape `DOCUMENT / SENDER CANDIDATES / KNOWN LIST`; no OCR-only text (patient name, diagnosis notes, account and address lines, markers) appears in any cloud request, Bridge row, task or push. The leak detector is self-tested on OCR text first.
- **Negative paths:** autopay sender rule, paid notice, existing correspondent, a cloud answer naming an unknown organization (not trusted), rerun of every stage without duplicates.
- **Failure handling:** local model down (review tag, or sensitive when keywords hit), non-JSON or invalid-category output, cloud matcher down, Paperless write failure (processed once on retry), master switch off, cloud sheet down (rows stay unsent, then sent once), backlog of 12 (batches of 10 and 2), Telegram down (retry without a second task; abandoned after 6 attempts with one durable report).
- **Limitations shown, not hidden:** D-8 a sensitive letter's abbreviated sender is no longer sent to the cloud matcher, so it can become a duplicate local correspondent (the accepted price of no egress); D-33 a status-update failure after task creation leads to a second task (at-least-once); D-34 one hand-edited row with a bad date stops the Reader until fixed; D-37 the Purge deletes by row numbers read earlier, so a concurrent manual delete shifts it onto the row below.
- **Regression checks:** D-38 and D-39 (an empty alias or sender-rule table no longer ends the classifier run) and D-40 (an impossible due date is treated as missing, never rolled into another date).
- **Found and fixed: D-48** (v1.13.3 sent the identical cloud matching request once per row of the egress table; v1.13.4 sends it once).
- **Found and fixed: D-49, D-50** (owner's follow-up privacy ruling): the known list admitted correspondents with no documents, and a failed egress-record write was silent; both FINDINGs against v1.13.4, fixed in v1.13.5 (known list = correspondents with a non-sensitive letter only; a local error report with the doc_id and the node, then a local alert).

## What is real and what is mocked

| Real | Mocked or synthetic |
|---|---|
| n8n 2.30.3 and its node implementations | Google Sheets API (in-memory workbook, `mock/mock_server.js`) |
| The production workflow logic: Code nodes, IF conditions, SQL, prompts, wiring | Telegram Bot API (recorded, never delivered); operator taps are simulated Telegram updates |
| PostgreSQL 16 (throwaway instance) | OpenAI and Ollama: **canned answers** (`fixtures/llm_responses.json`, `fixtures/documents.json`), so model quality is **not** tested |
| | Paperless-ngx REST API (Demo D): synthetic documents; OCR is **not** performed |
| | Google Tasks API (Demo D): in-memory task list (`state/tasks.json`) |
| Webhooks, the Wait/resume mechanism, error workflows, sub-workflow calls | The database schema: reconstructed from the workflow SQL (`fixtures/schema.sql`), not the production schema |
| | All data: synthetic |

## What the demo copies change

`scripts/prepare_demo.js` writes demo copies and never edits `workflows/`. It swaps credentials, sheet IDs and redacted URLs for local ones, and it verifies that the Code-node JavaScript is unchanged. Three additions are clearly labelled:
- **Harness workflows** named "DEMO HARNESS – …": one starts the Approval Gate the way a caller does, one fails on purpose to trigger the error workflow.
- Demo D: the classifier's redacted Paperless URLs point to the local Paperless mock, with a separate dummy Paperless token; the Bridge Sender's service-account key is generated per run and only ever signs a request to the local token mock.
- A "DEMO Manual Trigger" is added next to the schedule trigger of schedule-only workflows, because the n8n CLI can only start manual triggers.
- Sheet columns that the nodes declare are added to the synthetic sheets.

## Results: PASS, FINDING, FAIL

- **PASS:** the expectation was met.
- **FINDING:** the expectation describes correct behaviour, and the **production logic did not meet it**. That is a defect in the system under test, reported for a production fix. The export stays identical to production.
- **FAIL:** the demonstration itself is broken. A run with any FAIL exits non-zero.
- **LIMITATION** steps assert a known, documented limit, for example that a hash chain without an external anchor cannot detect a full rewrite (A-10), or that the Bridge Reader creates tasks at least once, so a failed status update leads to a second task (D-33).

## Running it

**Only on a disposable Linux machine or a CI runner, never on a workstation or a production host.** The script needs root (or sudo) for the namespace, binds port 443 inside it and starts throwaway services.

```
bash demo/scripts/run_demos_local.sh            # all demos; DEMOS="a" for one
```

- **Two phases.** Phase 1 has network access and only installs n8n 2.30.3 into a temporary folder (skipped with `N8N_DIR`). Phase 2 re-enters the script with `unshare --net --mount`: only the loopback interface exists, and `/etc/hosts` is a private bind-mounted copy that maps the mocked API hosts to 127.0.0.1. The real `/etc/hosts` is not edited.
- **Needs:** Linux, Node 22.22+ (required by n8n 2.30.3), openssl, root or sudo, util-linux `unshare`, python3 if `ip` is missing, PostgreSQL 14+ binaries (Demos C and D), and free ports 443, 5433, 5678, 5679, 5690, 8000, 11434.
- **Results:** written to `demo/results/` (or `RESULTS_DIR`).
- **Exit code:** any FINDING (a regression in the system under test) or FAIL exits nonzero. `DEMO_ALLOW_FINDINGS=1` is only for an explicit historical or diagnostic run; `tests/demo_exit_gate_test.js` proves this behaviour.
- **CI:** the `demos` job in `.github/workflows/ci.yml` runs the same script on `ubuntu-24.04` and keeps the results as an artifact. Portfolio package v0.9.5 passed all four demonstrations in the public CI run linked in the [main README](../README.md); 100/100 expectations met and 951 requests to mocks.

**Egress control.** Egress is denied by the kernel, not by proxy settings: inside the namespace there is no interface but loopback, no route and no DNS. Before any scenario runs, `scripts/check_isolation.js` probes DNS, direct TCP to public addresses, an HTTPS request with no proxy, and the original outbound proxy. Every probe must fail, while the mocked hosts must resolve to 127.0.0.1 and answer; otherwise the run stops. The mocks bind to 127.0.0.1 only, and `scripts/check_egress.js` then accounts for every request they received. A dead proxy (`127.0.0.1:9`) remains as defence in depth. `ISOLATE_NET=0` runs without the namespace for development only; egress is then observed, not enforced, and the results say so.

**Not provided:** a Docker Compose route. It could not be executed while this package was built, and an unexecuted harness would be a claim without evidence.

## Files

| Path | Purpose |
|---|---|
| `scripts/run_demos_local.sh` | Bring-up, scenarios, teardown |
| `scripts/prepare_demo.js` | Demo copies, dummy credentials, fixtures |
| `scripts/run_demo_a.js`, `run_demo_b.js`, `run_demo_c.js`, `run_demo_d.js` | Scenarios and expectations |
| `scripts/check_isolation.js` | Network isolation probes, run inside the namespace |
| `scripts/loopback_up.py` | Brings loopback up in the namespace when `ip` is missing |
| `scripts/check_egress.js` | Egress accounting; requires the isolation proof |
| `scripts/gen_certs.sh` | Throwaway test CA and certificate for the mocked hosts |
| `mock/mock_server.js` | Sheets, Telegram, OpenAI (HTTPS), Ollama and Paperless-ngx (HTTP) mocks, with fault injection |
| `fixtures/schema.sql`, `fixtures/llm_responses.json` | Reconstructed schema; canned model answers |
| `fixtures/documents.json` | Demo D: synthetic letters, correspondents, alias and sender rules, canned local and cloud model answers |
| `results/` | Recorded results of the last run |
