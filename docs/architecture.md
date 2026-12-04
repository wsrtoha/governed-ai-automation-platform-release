# Architecture

## 1. Shape of the system

P12 runs on **two n8n substrates** with a deliberate one-way boundary between them.

| Layer | Runs on | Responsibilities |
|---|---|---|
| Cloud orchestration | Managed n8n (cloud) | Email ingest and classification, commitments, task and queue writers, approvals, kill switch, audit sink and chain verification, cloud-side watchdogs, error workflow |
| Self-hosted processing | n8n 2.30.3 in Docker on WSL2 (one laptop) | Paper-mail OCR and classification, local LLM, SMS intake and processing, phone liveness pings, local error reporting, heartbeat beacon, message-bus monitor |
| Persistence | Google Sheets (operator-visible state, audit log), PostgreSQL 16 (local durable state, queues, ledgers) | – |
| Models | OpenAI and Anthropic (cloud APIs), Ollama with Qwen 2.5 7B (local) | – |
| Operator interface | Telegram bots | Approvals, alerts, commands |

```
 Cloud n8n ──────────────► OpenAI / Anthropic
   ▲   │
   │   └── Telegram (approvals, alerts, /killswitch)
   │
   │  (1) minimized obligation rows, via a sheet (Bridge)
   │  (2) heartbeat beacon
   │
 Self-hosted stack ──────► Ollama (local only)
   │  ├─► OpenAI (SMS recall audit, optional; correspondent matching: derived metadata, never the document text)
   │  └─► Telegram (operator alerts)
   ▲
 Operator phone (SMS, liveness pings) over a private overlay network
   (no inbound path from the cloud layer or the public internet)
```

## 2. Key decisions and trade-offs

| Decision | Why | Trade-off accepted |
|---|---|---|
| **Low-code orchestration (n8n) plus Code nodes** | Fast iteration by one operator; every step is visible in execution history; integrations come built in | Version control and testing are weaker than in a code-first service. Mitigated by exact versioned names, full-JSON releases and an import ritual |
| **Hybrid cloud and self-hosted** | Cloud for always-on email and task work; self-hosted so that the full text of documents stays in the house, and for a free local model | Two kill switches, two error paths, and a laptop as a single point of failure for the local half |
| **One-way boundary (local → cloud only)** | The self-hosted stack exposes no inbound path to the public internet or to the cloud orchestration layer. The only callers are the operator's phone (two webhooks) and administration, both over a private overlay network; webhook requests must carry the operator's overlay identity. Outbound paths are named: Bridge rows, heartbeat, alerts, model API calls | The cloud kill switch cannot stop the local stack; that needs a local SQL switch. Documented gap. The optional SMS recall audit sends SMS text to a cloud model |
| **Deterministic before LLM** | Rules are cheap, explainable and testable; LLMs are used only where rules cannot decide | Rules need maintenance; a safety-net recheck catches rule false-negatives |
| **Second-provider review** | A model from a different provider reviews selected decisions. This reduces shared failure modes, but it does not make errors statistically independent | Extra latency and cost, limited to the subset that benefits |
| **Sheets as operator-visible state** | The operator can read and correct state without tooling | Weak typing, size limits, formatting surprises (see the scientific-notation hash case). A migration to PostgreSQL is queued, not done |
| **Hash-chained audit in a sheet** | Tamper-evidence without new infrastructure | SHA-256-derived chain, truncated to 16 hex characters. It detects edits to individual rows, but without an external trusted anchor it does not resist a rewrite of the whole chain by someone with write access. Verification is periodic, not per write |
| **Telegram for approvals** | Already on the operator's phone; inline buttons | Pull-based approvals were rarely used in practice. Later designs moved to push summaries |
| **Local 7B model on a laptop CPU** | Zero marginal cost; local inference itself sends nothing out (other calls in the same workflow may, see ai-model-strategy.md) | About 4–5 tokens/s; used only for short extraction, never for long generation |

## 3. Data flows (summary)

1. **Email** – Gmail → Ingest → Classification (rules → LLM → derivation → second-model audit) → queues (manual review, active, waiting-on-others) → push notifications and tasks.
2. **Commitments** – queues and sent mail → extraction → second-model verification → commitments sheet → follow-up reminders.
3. **Paper mail** – scanner → Paperless OCR → Document Sensitivity Classifier (keyword gate → local LLM) → local obligation queue → Bridge Sender (minimal fields, periodic) → cloud reader → task and reminder. In the cloud, Bridge Reader creates Google Tasks directly (legal and tax: Telegram push) and Bridge Purge removes rows whose task is done. Diagram and demonstration: [../architecture/document-pipeline.mmd](../architecture/document-pipeline.mmd), Demo D.
4. **Actions with external effect** – caller → Approval Gate → Telegram → Callback Handler → resume → audit.
5. **Audit** – workflows → Audit Sink → hash-chained log → periodic and on-demand verification.
6. **Health** – local beacon → cloud watchdog; phone ping → local monitor; error workflows on both substrates (the local one durable-first); verifier dead-man's switch; message-bus ledger and hourly health report.
7. **SMS** – phone → SMS Intake (auth, filter, parameterized store) → SMS Processor (local extraction → optional cloud recall audit → merge, never drop) → retention erasure.
8. **Tasks** – approved queue rows → Approval Gate → Google Tasks (Task Sync); completion → queue (Task Completion Sync).

## 4. Status labels

| Component | Status |
|---|---|
| Everything in `workflows/` | Production (see maturity matrix for nuance) |
| Hash re-verification at approval callback | Designed, deferred (documented low-severity gap) |
| Cloud-to-local kill switch | Not built (no inbound path by design) |
| Sheets → PostgreSQL migration for cloud state | Planned |
| Private/self-hosted LLM beyond the 7B local model | Planned, deliberately not started |
| Voice interface, news intelligence, decision-support modules | Planned or partial; not represented here |

Diagrams in `architecture/` show only components marked production here. Anything else is labeled on the diagram.
