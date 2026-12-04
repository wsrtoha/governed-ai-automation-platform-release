# Maturity Matrix

| Label | Meaning |
|---|---|
| Prototype | Built and import-validated for demonstration; never run in production |
| Production | Scheduled or active in the live system and observed working on real data |
| Production (read-only) | Live, but its write or egress actions are deliberately disabled |
| Designed | Specified; not built or not deployed |
| Planned | Roadmap item |

| Capability | Status |
|---|---|
| Email ingest, classification, second-model audit, safety net | Production |
| Commitments extraction with second-model verification | Production |
| Paper-mail OCR, local-LLM classification, obligation bridge, Google Tasks | Production. Classifier, Bridge Sender, Bridge Reader and Bridge Purge demonstrated in Demo D with mocked Paperless, models, Sheets, Tasks and Telegram (OCR not exercised). Privacy-boundary gap and date defect found in Demo D, fixed in v1.13.3 / v1.2; D-48 (repeated cloud matching call) fixed in v1.13.4; D-49, D-50 (follow-up privacy ruling) fixed in v1.13.5 |
| Approval gate (Tier 0/1), callback handling, kill switch | Production (low real-world approval use – see human-in-the-loop.md). Callback checks fixed after Demo B (v2.5.7 / v1.5) |
| Audit sink, hash chain, weekly verification | Production |
| Host and SMS watchdogs, error workflows, canary | Production |
| SMS intake, local extraction, optional cloud recall audit, retention erasure | Production |
| Phone liveness pings and monitor; durable-first local error reporting | Production |
| Audit chain re-chaining; verifier dead-man's switch | Production |
| Approved queue rows → Google Tasks; completion sync back | Production |
| SHOWCASE SMS extractor (single-workflow demo) | Prototype – never run in production |
| Multi-assistant message-bus monitor | Production (read-only) |
| Callback hash re-verification | Designed (deferred) |
| Cloud state migration to PostgreSQL | Planned |
| Dynamic model router, private LLM expansion, voice, news | Planned |

## Workflow count

**64 published n8n workflows (49 cloud + 15 self-hosted), counted 2026-12-03.** The count comes from the Published lists of both n8n instances. Test workflows and retired or unpublished workflows are not counted. Published means enabled in n8n; it does not by itself prove recent executions. The number changes as versions are replaced and retired, so it is always quoted with its date.
