# Security and Privacy Controls

| Control | Where | Notes |
|---|---|---|
| Global kill switch | Cloud sheet (Master Switch Control); local PostgreSQL `p12_master_switch` | First-node gate in the scheduled workflows that implement it. Exceptions by design: the SMS liveness intake (telemetry flows while work is paused) and the error workflow (it has its own off-ramp). The cloud switch does not reach the self-hosted stack |
| Approval tiers | Approval Gate | Tier 0 audited bypass; Tier 1 human approval with timeout; higher tiers fail closed |
| Operator-only commands | Master Switch Control | Commands from any other chat are refused and reported (Demo B-11) |
| Operator-only button callbacks | Approval Callback Handler, FollowUp Done Callback Handler | Taps from any other account are refused and audited (Demo B-5, B-15). Fixed in v2.5.7 / v1.5 after Demo B showed the check was inert in earlier versions |
| Authenticated audit ingress | Audit Sink (header auth) | Schema validation, dead-letter queue, last-resort alert |
| Tamper evidence | SHA-256-derived hash chain (truncated to 16 hex), Audit Chain Verify | Detects edits to individual rows, archive/live stitching, anchor mode, explicit failure classes. Without an external trusted anchor, it does not resist a full-chain rewrite |
| Partial data minimization | Masking of contiguous 7+ digit runs before external LLMs and before audit writes | Deterministic, fail-closed; not anonymization (see ai-model-strategy.md) |
| Local processing of document text | Document Sensitivity Classifier + Ollama | Keyword-decided sensitive classes; the full document text is read only locally. Derived metadata can go to a cloud model for correspondent matching (exact fields and condition in ai-model-strategy.md; tests DSC-1..DSC-5) |
| Alert content | Telegram alerts from both substrates | Alerts can include an SMS sender number, workflow and node names, and up to 300 characters of an error message. They are an egress path and are treated as one |
| SMS retention | SMS Processor | Text erased after 7 days (noise) or 30 days; one-time codes after audit or 48 h; drop telemetry keeps counts, not text |
| Webhook identity | SMS Intake, Ping Intake | Reachable only over the private overlay network; the operator's overlay identity header is required |
| Bounded egress | Bridge Sender | Minimal field set, parameterized SQL, bounded batches, gated |
| No inbound path to the local stack | Network design | Services are not published to the internet; administrative access uses a private overlay VPN |
| Parameterized SQL | All PostgreSQL nodes after the injection sweep | See case study 04 |
| Secrets | n8n encrypted credential store; encryption key held in two independent places | Never in workflow JSON, logs or chat |

## Threat model

Assets, trust boundaries, threats, controls and residual risks are in [threat-model.md](threat-model.md).

## Known open items (documented, not hidden)

- Approval callback payload-hash re-verification is deferred (low severity under the single-user model, with an enforced re-evaluation trigger if a multi-user or external callback surface is ever added).
- Network exposure of each self-hosted service is reviewed periodically; findings are fixed privately and are not listed here.
