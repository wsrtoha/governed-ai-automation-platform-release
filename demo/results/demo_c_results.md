# Demo C – local reliability and hybrid AI: results

Run 2026-12-04T11:21:44.111Z – 2026-12-04T11:22:21.906Z, n8n 2.30.3. **19/19 expectations met, 0 finding(s), 0 failure(s).**

Real n8n executions of the production Ping Intake, Ping Monitor, Local Error Reporter, SMS Intake and SMS Processor (demo copies: credentials, hosts and placeholders swapped, logic unchanged) on a throwaway PostgreSQL whose schema was reconstructed from the workflow SQL. Ollama, OpenAI and Telegram are local mocks with canned answers, so model quality is NOT tested; the routing, merge, egress, retention and failure-handling logic is. A clearly labelled harness workflow fails on purpose to trigger the error workflow.

| ID | Expectation | Result | Observed |
|---|---|---|---|
| C-1 | Phone ping with the operator overlay identity -> status row upserted with typed fields | PASS | `{"http":200,"row":["77","t","demo-1.0"]}` |
| C-2 | Ping with a foreign overlay identity -> ignored, status unchanged | PASS | `{"http":200,"battery_level":"77"}` |
| C-3 | Ping while the kill switch is OFF -> still recorded (telemetry bypasses the switch by design) | PASS | `{"http":200,"battery_level":"66"}` |
| C-4 | No ping for 40 min (cadence 10) -> Ping Monitor sends a heartbeat-gap alert and records it | PASS | `{"alerts":["🔕 <b>Phone heartbeat gap</b>\nNo ping re"]}` |
| C-5 | Monitor runs again 1 min later -> no second alert (at most one per 2 h) | PASS | `{"alerts":0}` |
| C-6 | Same gap with the kill switch OFF -> monitor is gated, no alert | PASS | `{"alerts":0}` |
| C-7 | A workflow fails -> error stored in PostgreSQL first, then one Telegram alert; record marked alerted | PASS | `{"http":200,"reports":[["DEMO HARNESS – failing workflow (not production)","unknown node","alerted"]],"alerts":1}` |
| C-8 | Same workflow fails again within 15 min -> stored, alert suppressed, suppressed counter incremented | PASS | `{"reports":["alerted","suppressed"],"new_alerts":0,"suppressed_count":"1"}` |
| C-9 | Reporter switched off through its off-ramp flag -> no alert and no record (the off-ramp is a full stop) | PASS | `{"records_before":"2","records_after":"2","alerts":0}` |
| C-10 | Valid SMS with the operator identity -> stored as pending (parameterized insert) | PASS | `{"http":200,"rows":[["pending","kept:E1,E2"]]}` |
| C-11 | SMS with a foreign overlay identity -> 401, nothing stored | PASS | `{"http":401}` |
| C-12 | SMS while the kill switch is OFF -> 503 so the gateway retries later, nothing stored | PASS | `{"http":503}` |
| C-13 | One-time code -> classified by the deterministic filter (not by a model); drop telemetry keeps counts, not text | PASS | `{"http":200,"inbox":[["otp_dropped","layerA:verification code"]],"drops":[["layerA:verification code","50"]]}` |
| C-14 | Bill SMS -> local model extracts the obligation; result stored; local model called with the date-anchored prompt | PASS | `{"row":["processed","bill","","agree"],"providers":["ollama","ollama","ollama","openai","openai","openai"]}` |
| C-15 | Cloud recall audit is called with the raw SMS text and sender (the documented egress), only to the mocked endpoint | PASS | `{"openai_calls":3,"includes_raw_text":true}` |
| C-16 | Local model says "no obligation", cloud auditor finds one -> row promoted (nano_recall), nothing dropped | PASS | `{"row":["processed","nano_recall","Demo Bank"],"note":"model answers are canned; this checks the merge rule, not model quality"}` |
| C-17 | One-time code text is erased once it has been audited | PASS | `{"body_erased":true,"audited":"t"}` |
| C-18 | Recall audit switched off -> only the local model is called; no SMS text leaves the host | PASS | `{"providers":["ollama"]}` |
| C-19 | Retention: text older than 30 days erased, noise text older than 7 days erased, failed rows older than 30 days flagged expired (not deleted), drop log older than 30 days purged | PASS | `{"rows":{"noise-1":{"status":"processed","body_null":true},"old-1":{"status":"processed","body_null":true},"old-2":{"status":"expired_unprocessed","body_null":true}},"old_drops":"0","note":"a PENDING row is fetched before the retention steps run, so an old pending row is still processed once in that run"}` |
