# AI Model Strategy

## Principles

1. **Deterministic first.** Sender rules, keyword gates, regex content gates and SQL guards run before any model call, and decide whatever they can decide.
2. **The smallest model that passes.** `gpt-5.4-nano` handles narrow extraction and matching; `gpt-5-mini` handles classification and binary rechecks.
3. **A second-provider reviewer.** Claude Sonnet audits or verifies selected decisions. A different provider reduces shared failure modes, though errors are not statistically independent. The verdict is a *signal*, logged and alarmed on, not an authority that silently overrides the primary result.
4. **Local for sensitive content, with stated exceptions.** The full text of scanned documents, which may be medical, legal or financial, is read only by a local 7B model (Ollama, Qwen 2.5 7B Q4_K_M). Metadata derived from it can leave: see the egress table below. SMS extraction also runs locally; an optional cloud recall audit then sees the SMS text. Email goes to cloud models after digit masking.
5. **Strict output contracts.** Enums are spelled out in the prompt, JSON is required, and invalid output goes to a fail-safe path. A parse failure never defaults to the "routine" class.
6. **Partial data minimization before egress (not anonymization).** Runs of 7 or more *contiguous* digits are replaced length-preservingly, keeping the last 4 digits. It is applied in Email Classification and Commitments Extraction before their external model calls and before audit writes, and it fails closed (the content is withheld) on error. It is **not** applied to the document-matching or SMS audit calls below. Digits separated by spaces or dashes, names and other identifiers are **not** masked; tests MK-3 and MK-4 document this.

## Where each model is used (in the published workflows)

| Workflow | Model | Role |
|---|---|---|
| Email Classification | gpt-5-mini | Bucket and priority classification (Information Extractor with schema); recheck of rule-skipped mail |
| Email Classification | Claude Sonnet | Second-provider audit of "no task needed" decisions |
| Commitments Extraction | gpt-5.4-nano | Candidate extraction |
| Commitments Extraction | Claude Sonnet (`claude-sonnet-4-6`) | KEEP/REJECT verification per candidate |
| Document Sensitivity Classifier | Qwen 2.5 7B (local) | Title, description, sender candidates, obligation fields |
| Document Sensitivity Classifier | gpt-5.4-nano | Correspondent-name matching, only for confident financial or routine letters with no sensitive keyword (egress class `full`), only when no local layer (alias, exact, fuzzy, containment) matched the sender and the document has no correspondent yet; the known list holds only correspondents that have such a letter |
| SMS Processor | Qwen 2.5 7B (local) | Obligation extraction from SMS, date-anchored prompt, temperature 0 |
| SMS Processor | gpt-5.4-nano (optional flag) | Recall audit: receives the raw SMS text, the sender and the local decisions labelled as possibly wrong; can promote a missed obligation, never drops one |

## What each cloud call can see

| Call | Sent | Never sent | Condition | Test |
|---|---|---|---|---|
| Email Classification, Commitments Extraction (OpenAI, Anthropic) | Email fields and body excerpts after digit masking | Contiguous 7+ digit runs | Every classified email | MK-1..MK-6 |
| Document Sensitivity Classifier, Nano Match (OpenAI) | A one-line document description written by the local model (for sensitive documents reduced to the category, e.g. "Official document (medical-related)"), 1–3 candidate sender names, the full list of known correspondents | The document text, the title, the original description of a sensitive document | Sender extracted, no local match, document has no correspondent yet | DSC-1..DSC-5 |
| SMS Processor, recall audit (OpenAI) | Raw SMS text, sender number, the local filter and extraction decisions | – | Audit flag on | SMS-1 |

Sender names and the known-correspondent list can themselves be sensitive (a clinic, a law firm). That residual is accepted for correspondent matching and stated here. Demo D records the exact request for every matching call (`demo/results/demo_d_outbound.json`) and checks that no OCR-only text is in any of them (D-6, D-29).

## The SMS recall trade-off

The SMS audit is the one place where a cloud model sees unmasked personal text from the local stack. It is a deliberate choice: the auditor exists to catch obligations the local model misses, and a missed bill or deadline costs more than the exposure of a short message. The audit is behind a flag, fails open to the local result, and the text is erased on the retention schedule afterwards.

## Observed constraints

- **Local inference.** Generation runs at about 4–5 tokens/s on the power-limited laptop CPU, and prompt evaluation at about 259 tokens/s. A document takes 24–70 s, about 4 minutes in the worst case. The timeout is 600 s, which leaves 2x headroom.
- **Routing is static.** It is fixed per workflow; there is no dynamic cost-based router. A minimal routing abstraction was designed and remains future work.
- **Prompts live in sheets.** Prompts are kept in an operator-maintained sheet with exactly one active row per prompt ID. A cut-over procedure (insert inactive → test → flip) avoids drift; a heterogeneous prompt state once caused a 20-hour fallback.
