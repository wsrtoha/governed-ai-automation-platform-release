# Security and Sanitization Boundary

This repository holds **sanitized reference implementations**, not production exports. The workflows are inactive and carry no credentials. Anyone who adds credentials and activates them will cause real external effects, so mock every external action in demonstrations.

## What was removed or replaced

Removal was scripted (`sanitize.py`, kept with the private review package) and then checked by manual review. Every value below was removed or replaced in every workflow, including nested parameters, expressions, Code-node JavaScript, SQL and embedded prompts:

| Category | Treatment |
|---|---|
| Credentials | Every credential reference is replaced by `REPLACE_WITH_TEST_CREDENTIAL` plus a generic type name. n8n does not export credential values, but a secret typed into code, a header or a URL would be exported like any other text; the scans below look for that |
| Workflow, node, webhook IDs | Workflow ids are placeholders (`pf` + 14 hex). Node, condition and assignment UUIDs are regenerated with the prefix `00000000-0000-4000-8000-`. Webhook paths are unique `demo-…` paths |
| References between workflows | Point at the export id of the file in this repository, or at a documented `EXCLUDED-…` alias for a workflow that is not published here (`workflows/references.json`). Production workflow ids are not stored |
| Google Drive, Sheets and document IDs | `<GOOGLE_FILE_ID>`. Sheet tab IDs are set to 0. Drive and Sheets URLs are reduced to `<REDACTED>` |
| Telegram chat IDs, large numeric IDs | `<TELEGRAM_CHAT_ID>` in parameters. Inside code and JSON, where a placeholder string would break the workflow, a non-zero numeric placeholder: `100000001` for the operator's id |
| Hostnames, private and tailnet addresses, instance URLs | `<PRIVATE_HOST>`, `<N8N_CLOUD_HOST>`, `http://<LOCAL_SERVICE>` |
| Email addresses, phone numbers, Gmail label IDs | `user@example.com`, `<PHONE>`, `Label_<ID>` |
| Personal names, locations, employer references | Neutral tokens (`Operator`, `<CITY>`, `<COUNTY>`) |
| Few-shot prompt examples derived from real correspondence | Rewritten as synthetic equivalents with the same structure |
| Pinned data, execution data, cached sheet names | Removed |

Public API endpoints (`api.openai.com`, `api.anthropic.com`, `www.googleapis.com`) are kept because they document the architecture.

## What is never in this repository

- Production payloads, logs, execution history.
- Operator-maintained prompts.
- Financial, medical or legal content.
- Infrastructure paths and host addresses.
- Material belonging to any employer.
- Material from any separate commercial work.

## Checks (run in CI on every push)

- **Workflow guard** (`tests/validate_workflows.js`, every key and value of every file): inactive; placeholder credentials; connections resolve; no captured data; unique demo webhook paths; no email address except `user@example.com`; no URL to a non-public host; every cross-workflow reference resolves (W-8); UUIDs regenerated (W-9); no opaque identifier-like token outside a documented allow-list (W-10); every Code node and `{{ }}` expression compiles (W-11); every static JSON parameter parses (W-12); every node id is a regenerated, unique UUID (W-13); every `workflowId` in any node holds an export id or a documented alias, no cached name or URL of a referenced object is kept, and no string contains an n8n editor path with a workflow id (W-14).
- **Privacy scan** (`tests/privacy_scan.js`, every text file, not only workflows): emails, phone numbers, IPs, URL hosts, home paths and long identifiers, with a self-test. A personal-term review (people, employers, places) is done outside the repository, so the term list is never published.
- **Negative controls** (`tests/guard_negative_controls.js`): each check is shown to catch an injected violation.
- **detect-secrets** over all files: 0 findings. As a control, the same scanner reported 34 high-entropy findings on the raw exports.
- **Manual review** of prompts, comments, SQL and request bodies, plus a word-bounded scan for personal, employer and venture terms. That review found and fixed items the automated rules missed: comments naming a card issuer, a production message id, production workflow ids in references, and placeholders that broke code and JSON.
- **Gaps caught after release candidates, and closed.** A real 16-hex Gmail message id in a pinned example (caught by W-10, removed; sanitizer rule added). 41 node ids and 5 condition or assignment ids that the sanitizer had overwritten with a document-id placeholder (harmless, but duplicate ids in a workflow; regenerated, and W-13 now fails on any such id). Pre-release drafts of this package (before v0.5) carried six internal n8n workflow ids in Execute Workflow nodes: 16-character ids that the opaque-identifier rule (then 18 characters or more) did not match. They are not credentials, but they are not published. Since v0.5 every reference resolves to an export id or a documented alias (W-8). W-14 extends that rule to every node type and to cached names and URLs, and the history of the private repository is checked for them before it is made public. All six were targets of Execute Workflow calls, each a sub-workflow with only an Execute Workflow trigger (no Telegram or webhook trigger whose secret could derive from its id).

## If you import these workflows

- Import them only into an **isolated** n8n test instance.
- Create test credentials that point at test accounts or mocks.
- Keep every workflow inactive unless you deliberately test it.
- Nodes that need credentials (Telegram, Gmail, Sheets, model APIs) fail until you supply your own test credentials. Plain HTTP calls that need no credentials (for example to a local model URL) are **not** stopped by missing credentials; block egress yourself. The demo harness does this with a loopback-only network namespace as the primary control, proven by negative probes, and keeps a dead proxy only as defense in depth (see `demo/README.md`).

## Reporting

This is a personal portfolio repository. If you find anything that looks like an accidental exposure, please report it to the repository owner.
