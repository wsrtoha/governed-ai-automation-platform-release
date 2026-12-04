# Threat Model

Scope: the P12 system as described in [architecture.md](architecture.md). The controls named here are listed in [security-and-privacy.md](security-and-privacy.md).

## Assumptions

- **Single user.** One operator is the administrator, the approver and the only consumer of the output. There is no separation of duties, and none is claimed.
- **Inbound content is untrusted.** Email, SMS, scanned documents and model output are treated as data that may be hostile or wrong.
- **Providers are trusted as services.** The managed n8n host, the model APIs, Google and Telegram are trusted to run as documented. Their own compromise is out of scope.

## Assets

| Asset | Why it matters |
|---|---|
| Operator correspondence and documents | Personal, and partly medical, legal or financial |
| Credentials and the n8n encryption key | Access to every connected account |
| Ability to act externally (create tasks, send drafts, write sheets) | A wrong or forged action has real effects |
| Audit log | The record of what the system did and why |
| Operator attention | Alert fatigue turns every other control into noise |

## Trust boundaries

1. **Internet → cloud n8n:** Gmail ingest, Telegram commands and callbacks, the authenticated audit webhook.
2. **Both substrates → model providers:** email after digit masking; for documents, derived metadata (description, sender names, known-correspondent list) when no local match exists, never the document text; SMS text when the recall audit is enabled. Exact fields: ai-model-strategy.md.
3. **Self-hosted stack ↔ outside:** nothing comes in from the cloud layer or the public internet. The phone reaches two webhooks over a private overlay network with an identity check. Outbound: minimized obligation rows, a heartbeat, alerts and model calls.
4. **Operator ↔ system:** Telegram, restricted to the operator's identity.

## Threats and controls

| # | Threat | Entry point | Controls | Residual risk |
|---|---|---|---|---|
| T1 | Prompt injection steers a model decision | Inbound email, SMS, documents | Deterministic rules decide first; strict output contracts with enums; invalid output goes to a fail-safe path; actions with external effect pass the approval gate; irreversible actions stay manual | A model can still be steered to a wrong but valid class. Second-provider review is a signal, not a guarantee |
| T2 | SQL injection through content written to PostgreSQL | Any content that reaches a SQL node | Parameterized SQL in every inspected node (case study 04); a standing rule and a build checklist for new nodes | The closure is scoped to the nodes inspected on the verification date |
| T3 | Sensitive data leaves for a cloud model | Document and email bodies | Local model for sensitive documents; Bridge Sender with a minimal field set; masking of contiguous 7+ digit runs, failing closed | Masking is partial minimization, not anonymization. Spaced or dashed numbers, names and subject lines pass (tests MK-3, MK-4, MK-6). When the SMS recall audit is on, SMS text and sender reach a cloud model unmasked (deliberate trade-off, see ai-model-strategy.md); retention erasure limits how long the text is kept locally. Document matching sends derived metadata, including sender names that can reveal a sensitive relationship. Operator alerts can carry an SMS sender number or up to 300 characters of an error message |
| T4 | Forged command or approval callback | Telegram | Commands and button callbacks: operator-only, refused and audited otherwise (Demo B-5, B-11, B-15). Replays are audited and change nothing (B-6) | Until v2.5.7 / v1.5 the callback checks were inert (found by Demo B, fixed the same day); buttons only appear in the operator's private chat. Callback payload-hash re-verification is deferred |
| T5 | Forged or malformed audit events | Audit webhook | Header authentication, schema validation, dead-letter queue, last-resort alert | Anyone holding the header credential can write valid events |
| T6 | Audit log tampering | Write access to the log | SHA-256-derived hash chain, truncated to 16 hex; periodic and on-demand verification | Detects edits to individual rows. Without an external trusted anchor it does not resist a full-chain rewrite; verification is periodic, not per write |
| T7 | Runaway automation or an operator mistake | Any scheduled workflow | Kill switch as a first-node gate in the scheduled workflows that implement it; tiered approvals, with higher tiers failing closed | The cloud switch does not reach the self-hosted stack, which has its own SQL switch. Documented exceptions: the SMS liveness intake and the error workflow's off-ramp |
| T8 | Silent failure | Any dependency | Watchdogs, error workflows on both substrates, heartbeat beacon, end-to-end SMS canary, fault-injection tests | The laptop is a single point of failure for the self-hosted half |
| T9 | Credential exposure | Exports, logs, chat, this repository | n8n encrypted credential store; encryption key held in two places; credentials never in workflow JSON; this repository is sanitized and scanned in CI | Compromise of the n8n account or the laptop itself is not mitigated here |
| T10 | Network attack on the self-hosted stack | Local services, phone webhooks | No services published to the internet; administration and the two phone webhooks over a private overlay network; webhooks require the operator's overlay identity and use parameterized SQL | Exposure is reviewed periodically; findings are fixed privately and are not listed here |

## Not considered

- Multi-tenant isolation and insider threats.
- Regulatory certification of any kind.
- Compromise of the hosting, model or messaging providers.

None of these is claimed.
