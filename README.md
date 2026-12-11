# Governed AI Automation Platform (P12)

[![ci](https://github.com/wsrtoha/governed-ai-automation-platform-release/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/wsrtoha/governed-ai-automation-platform-release/actions/workflows/ci.yml?query=branch%3Amain)

A personal production AI automation system, designed and operated by one person. Design and early build began in February 2026; the n8n production record starts in late April 2026 and the hash-chained audit log on 2026-05-04. It is **not** a commercial or multi-user deployment. The system has 64 published n8n workflows (49 cloud + 15 self-hosted), counted 2026-12-03 (published inventory, not a count of recently executed or active workflows). This repository holds 24 of them and one prototype demo, sanitized for public review, with the evidence that they do what the docs say.

## Example in action

Demo B runs sanitized copies of the production approval workflows, logic unchanged, in a real, isolated n8n with mocked Telegram and Google Sheets. It needs a disposable Linux machine or a CI runner (see [demo/README.md](demo/README.md)):

```
DEMOS="b" bash demo/scripts/run_demos_local.sh
```

Excerpt (rows B-2, B-4, B-5, B-12) from the committed [`demo/results/demo_b_results.md`](demo/results/demo_b_results.md):

| ID | Expectation | Result | Observed |
|---|---|---|---|
| B-2 | Operator taps Approve -> callback handler resumes the waiting gate; log approved, message updated, decision audited | PASS | `{"status":"approved","approver":"Operator","telegram":["editMessageText",""],"audit":["approval.granted"]}` |
| B-4 | No answer within the configured 5 s timeout -> log timed_out, timeout audited (fails closed: no approval) | PASS | `{"status":"timed_out","audit":["approval.config.timeout_override","approval.requested","approval.timeout"]}` |
| B-5 | Approve tapped by a non-operator account -> refused and audited, request stays pending | PASS | `{"status":"pending","audit":["approval.callback.invalid_signature"]}` |
| B-12 | LIMITATION: approvals are not re-verified against the payload hash at callback time (hash_verification_result stays not_applicable) | PASS | `{"approved":1,"hash_verification":["not_applicable"]}` |

These rows come from the committed run of the portfolio package on mocked services, not from the live personal system. Full run: 17/17 expectations met, 0 findings, 0 failures.

## What you can verify here

| Evidence | Where | Result |
|---|---|---|
| Code-node logic on synthetic data, including exactly what leaves the host for cloud models | `node tests/run_code_node_tests.js` | 42/42 |
| Whole production workflows executed in a real, isolated n8n with mocked services | [demo/](demo/) | A audit integrity 14/14 · B human authorization 17/17 · C local reliability and hybrid AI 19/19 · D privacy-aware document processing 50/50 · run in a loopback-only network namespace; direct-connection probes all blocked |
| Sanitization and structure of every file | `node tests/validate_workflows.js` and `tests/guard_negative_controls.js` | 25/25 files clean; every check caught its injected violation |
| Demo release gate | `node tests/demo_exit_gate_test.js` | any FINDING or FAIL exits nonzero: 6/6 |
| Privacy scan of every text file | `node tests/privacy_scan.js` (and `--self-test`) | emails, phone numbers, IPs, URL hosts, home paths, long identifiers: 0 findings; each pattern caught its injected example |
| CI | [.github/workflows/ci.yml](.github/workflows/ci.yml) | Portfolio package v0.9.5 passed all three jobs on [GitHub Actions, December 4, 2026](https://github.com/wsrtoha/governed-ai-automation-platform-release/actions/runs/47436698624). A–D: 100/100 expectations met, zero failures or findings; 951 requests exclusively to mocked services with kernel network isolation. The run records tool versions and downloadable result checksums. This validates the portfolio package, not a live production deployment. |

**Found and fixed.** The first run of the approval demonstration found four defects in production logic: the callback operator check always passed (three IF nodes stored their conditions in a format n8n reads as "true"), so a replayed tap could rewrite a decided log row; an unknown action type ended without an audit record; and a row-not-found audit path was unreachable. A scan of 282 archived exports found the same IF defect in one more handler. All of them were found by an isolated demo of the sanitized exports, then confirmed against production, fixed and live-checked by the operator the same day (Approval Callback Handler v2.5.7, Approval Gate v2.0.14, FollowUp Done Callback Handler v1.5). Demo B now runs against the fixed versions and keeps those cases as regression checks; the first run's results are kept in [demo/results/first-run/](demo/results/first-run/).

**Found and fixed, again.** Hardening the demo exposed two more defects in the Audit Chain Re-Chainer. First, two audit rows stamped in the same millisecond made it write the second row's hash into the first row; the next Verify reported a break. Its duplicate guard checked three fields, but n8n's Sheets update matched on the first one only. Second, its halt alert never fired. Both were confirmed in the n8n source (read in 2.30.3; production cloud runs 2.49.7, and v2.6 no longer depends on that code path) and by reproduction. A read-only check of production data, starting from the current chain anchor, found no instance of the first defect. The fix (Re-Chainer v2.6) writes by row number after a pre-write identity check, which narrows the row-shift window but does not close it atomically; the operator deployed it and live-checked it the same day. Demo A covers both cases (A-13, A-14); a control run against v2.5 is kept in [demo/results/first-run/](demo/results/first-run/).

**Found and fixed: paper mail.** Demo D found that an impossible due date written by the local model (2027-02-30) passed the classifier's format-only check and was stored as a different, real date the letter never stated (D-40), and that an empty alias or sender-rule table ended the classifier run (D-38, D-39). The same isolated demo showed that document titles and sender names of sensitive letters reached the operator's own cloud task list. This was ruled a privacy-boundary gap, and that path was restricted to a minimal field set with fail-closed enforcement at the egress point (D-9). All of these were confirmed on a test instance, fixed (Document Sensitivity Classifier v1.13.3, Bridge Sender v1.2; current classifier v1.13.5), deployed and live-checked by the operator. The path of a non-sensitive letter with an obligation to the cloud sheet is covered by the demonstration but has not yet been observed live. Earlier cloud task entries are not claimed as cleaned. A control run against the superseded versions is kept in [demo/results/first-run/](demo/results/first-run/).

**Follow-up ruling, found and fixed.** Running Demo D against the fixed versions exposed a cloud matching call repeated once per row of the new egress table (D-48, fixed in v1.13.4). The owner's follow-up privacy ruling then tightened two rules: the cloud matcher's known list holds only correspondents with at least one non-sensitive letter, because a correspondent emptied by re-filing can carry a sensitive name (D-49), and a failed write of the per-letter egress record must be reported locally instead of silently skipped (D-50). Both were added to Demo D as findings against v1.13.4 and fixed in v1.13.5, deployed by the operator.

## The problem

A single operator receives a steady stream of mixed inputs: email that needs triage, commitments buried in threads, paper mail, SMS alerts and follow-ups that must not be lost. P12 turns that stream into a small set of reviewed, prioritized actions. Higher-risk actions wait for the operator's approval. Low-risk ones run automatically but stay visible: tier-0 approvals go through an audited bypass, and the Bridge Reader creates Google Tasks from paper mail directly.

## Architecture

```mermaid
flowchart LR
  subgraph Cloud["Managed cloud n8n"]
    EC[Classification and extraction] --> Q[Operator queues]
    AG[Approval gate]
    AS[Audit sink and hash chain]
  end
  subgraph Local["Self-hosted n8n + Docker"]
    DSC[Document classifier] --> OL[(Local LLM)]
    SMS[SMS intake and processor] --> OL
    BS[Bridge sender]
    LM[Liveness and local error reporting]
  end
  PH([Operator phone]) -->|SMS and pings, private overlay| SMS
  EC -->|data| LLM[OpenAI + Anthropic reviewer]
  SMS -->|SMS text, when the recall audit is on| LLM
  BS -->|data: obligation fields| Q
  LM -->|alerts| OP
  AG <-->|approval| OP([Operator via Telegram])
  EC -.->|audit| AS
  AG -.->|audit| AS
```

The two substrates are joined by a **one-way boundary**: nothing in the cloud layer or on the public internet can call into the self-hosted stack. The operator's phone reaches two webhooks (SMS, liveness pings) over a private overlay network, and each request must carry the operator's overlay identity. Outbound traffic is limited to named paths: obligation rows (Bridge Sender), a heartbeat, operator alerts, and model API calls. What a cloud model can see is stated per path in [docs/ai-model-strategy.md](docs/ai-model-strategy.md): the full text of a scanned document stays local, but derived metadata does not, and SMS text goes to a cloud model when the recall audit is enabled. This is minimization by design, not a guarantee that nothing sensitive leaves.

**Paper mail, privacy first.** Scanned letters are read in full only by a local model. A keyword gate locks medical, legal and similar documents as sensitive before any model runs. A cloud model is asked only to match a sender name, only for confident financial or routine letters with no sensitive keyword, and only when local matching fails; it receives a one-line description, 1–3 sender candidates and a known list limited to correspondents that have such letters (or none). Obligations leave the local stack only through the Bridge Sender. For those letters it sends type, due date, amount, sender and title (with 7+ digit runs masked); for every other letter it sends only type, due date, amount and a generic title such as "Sensitive document - see Paperless #<id>". The Bridge Sender enforces this on its own and treats a missing class as sensitive. Demo D runs this pipeline end to end on synthetic letters, from the Paperless inbox to Google Tasks and their purge, and records every byte that would leave the machine (OCR and model quality are not exercised). The demo also shows one trade-off: without the cloud matcher, an abbreviated sender of a sensitive letter can become a duplicate local correspondent (D-8). See [architecture/document-pipeline.mmd](architecture/document-pipeline.mmd), [demo/results/demo_d_outbound.json](demo/results/demo_d_outbound.json).

Design principles: deterministic rules before LLMs; strict output contracts with fail-safe defaults; a second-provider review of selected model decisions; local inference for sensitive documents; a tiered approval gate and a kill switch; a hash-chained audit log. Details: [docs/architecture.md](docs/architecture.md), [docs/threat-model.md](docs/threat-model.md).

**Maturity.** Everything described here runs in a personal, single-user production system; the demonstrations use synthetic data and mocked services. Per-component status: [docs/maturity-matrix.md](docs/maturity-matrix.md).

## Roles

**The operator** is the sole architect and operator. He defined the requirements, architecture, governance rules and acceptance criteria, made the production decisions, and imported, tested and ran every release.

**AI collaborators.** Workflow JSON and Code-node JavaScript were written with **AI coding assistants under his direction**. The operator did not hand-edit workflow nodes. The tests and demonstrations in this repository were also built with AI assistance.

## Workflows

| Area | Workflows | Substrate |
|---|---|---|
| Ingestion and classification | Email Classification, Commitments Extraction | Cloud |
| Privacy-aware local processing | Document Sensitivity Classifier, Bridge Sender, SMS Intake, SMS Processor | Local |
| Human approval and control | Approval Gate, Approval Callback Handler, FollowUp Done Callback Handler, Master Switch Control | Cloud |
| Audit and governance | Audit Sink, Audit Chain Verify, Audit Chain Re-Chainer, Audit Verify Heartbeat | Cloud |
| Monitoring and recovery | SMS Channel Watchdog, Error Notifications | Cloud |
| Monitoring and recovery | Message Bus Monitor, Ping Intake, Ping Monitor, Local Error Reporter | Local |
| Integration and sync | Task Sync, Task Completion Sync, Bridge Reader, Bridge Purge | Cloud |
| **Prototype demo** (never run in production) | SHOWCASE – SMS Obligation Extractor v3 | Local |

Each one is described in [docs/workflow-catalog.md](docs/workflow-catalog.md); five engineering incidents are written up in [docs/case-studies/](docs/case-studies/). Validation levels and test lists: [docs/testing-and-validation.md](docs/testing-and-validation.md).

## Quickstart

```
node tests/validate_workflows.js
node tests/run_code_node_tests.js
```

Node 20+, no dependencies, no network. The demonstrations need Node 22.22+ (n8n 2.30.3) and a disposable Linux machine or a CI runner: see [demo/README.md](demo/README.md).

The workflows arrive inactive and without credentials. Adding credentials and activating a workflow would cause real external effects (messages, writes, model calls), so mock every external action. See [workflows/README.md](workflows/README.md).

## Limits

- 24 of the 64 published workflows are included. Finance and other personal-domain workflows are excluded; two helper workflows are referenced by alias only.
- In the demonstrations, model answers are canned: they test the logic around the models, not model quality. Demo D does not exercise OCR, the real models, or the real Google Tasks and Telegram services.
- Operator prompts, payloads and logs are never included. Apart from the workflow count and the test results in this repository, no figures for throughput, accuracy, cost or savings are claimed.

## License

No license is granted. All rights reserved. You may read and review the code here; reuse requires permission from the owner.
