# Workflows (sanitized reference implementations)

| Folder | Files |
|---|---|
| `ingestion-classification/` | Email Classification v3.18, Commitments Extraction v1.20 |
| `privacy-local/` | Document Sensitivity Classifier v1.13.5, Bridge Sender v1.2, SMS Intake v1.13, SMS Processor v1.6.2 |
| `human-approval/` | Approval Gate v2.0.14, Approval Callback Handler v2.5.7, FollowUp Done Callback Handler v1.5, Master Switch Control v4.4 |
| `audit-governance/` | Audit Sink v1.5, Audit Chain Verify v2.1.9, Audit Chain Re-Chainer v2.6, Audit Verify Heartbeat v1.2 |
| `monitoring-recovery/` | SMS Channel Watchdog v1.6, Error Notifications v1.5, Message Bus Monitor v0.3.3, Ping Intake v1.0.1, Ping Monitor v1.0.2, Local Error Reporter v1.4 |
| `integration-sync/` | Task Sync v1.9.16, Task Completion Sync v8.4.7, Bridge Reader v1.4, Bridge Purge v1.1 |
| `demo-prototype/` | SHOWCASE – SMS Obligation Extractor v3 (**prototype, never run in production**) |

## Importing (isolated test instance only)

- **Tested on:** n8n 2.30.3. Other 2.x versions are likely to work but were not tested.
- **UI import:** Workflows → Import from File. Each workflow arrives inactive.
- **CLI import:** `n8n import:workflow --input=<file>` (each file carries a placeholder `id`, which the CLI requires).
- **Credentials:** every credential reference reads `REPLACE_WITH_TEST_CREDENTIAL`. Create test credentials of the named type and select them, or leave them unset so that external calls fail closed.
- **Nodes used:** only built-in n8n nodes (Schedule, Webhook, Execute Workflow, Telegram, Google Sheets, Gmail, Google Drive, Google Tasks, HTTP Request, Postgres, Code, IF, Switch, Set, Wait, Error Trigger, Respond to Webhook, Information Extractor with OpenAI Chat Model). No community nodes.
- **External actions:** Telegram, Gmail, Sheets writes, Drive updates and model calls all need your own test accounts. Never point these files at production accounts.
- **Known limitation:** sheet and file identifiers are placeholders, so a full end-to-end run needs test sheets with matching column layouts. Column names can be read from the Code nodes and the Sheets node schemas.
- **Runtime requirements found in the demonstrations:** Code nodes use `require('crypto')`, so n8n needs `NODE_FUNCTION_ALLOW_BUILTIN=crypto`; n8n 2.x only calls sub-workflows that are **published** (Approval Gate, Approval Callback Handler, FollowUp Done Callback Handler, Audit Chain Verify, and Local Error Reporter as the error workflow).
- **Placeholders that matter at runtime:** the operator's Telegram id is `100000001` inside code and IF conditions; replace it with your test account's id. Webhook paths are `demo-audit-sink`, `demo-sms-intake`, `demo-ping-intake`.

## References between workflows

`references.json` lists every Execute Workflow reference. Targets in this repository use their export id, so importing the files is enough. Two targets are **not** published here and use explicit aliases; a call to them fails until you point it at your own workflow:

| Alias | Called from | What it is |
|---|---|---|
| `EXCLUDED-task-command-handler` | Master Switch Control | Operator command handler for task actions from Telegram |
| `EXCLUDED-approval-display-builder` | Task Sync | Utility that formats the Telegram approval card |

A runnable, mocked setup for 12 of these workflows is in [../demo/](../demo/).
