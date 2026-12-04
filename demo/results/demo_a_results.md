# Demo A – audit integrity: results

Run 2026-12-04T11:20:10.328Z – 2026-12-04T11:20:43.414Z, n8n 2.30.3. **14/14 expectations met, 0 finding(s), 0 failure(s).**

Real n8n executions of the production Audit Sink, Audit Chain Re-Chainer and Audit Chain Verify (demo copies: credentials and sheet IDs swapped, logic unchanged). Google Sheets and Telegram are local mocks.

| ID | Expectation | Result | Observed |
|---|---|---|---|
| A-1 | Valid event -> 204, one row appended (unhashed until re-chaining) | PASS | `{"http":204,"audit_rows":9,"chain_hash":""}` |
| A-2 | Missing auth header -> rejected, nothing written | PASS | `{"http":403,"audit_rows":9}` |
| A-3 | All-invalid batch -> 400, rejected events go to the dead-letter sheet, audit log untouched | PASS | `{"http":400,"audit_rows":9,"dlq_rows":2}` |
| A-4 | Mixed batch (2 valid, 1 invalid) -> 204, 2 rows appended, 1 dead-lettered | PASS | `{"http":204,"audit_rows":11,"dlq_rows":3}` |
| A-5 | Same event sent twice -> two rows (the sink does not deduplicate; idempotency belongs to callers) | PASS | `{"audit_rows":13}` |
| A-6 | Verify with an unhashed tail -> PASS over the hashed rows only; the tail is not yet covered | PASS | `{"result":"PASS","rows_verified":"8","hashed_rows":8,"total_rows":14,"config_status":"PASS at 2026-12-04T11:20:16.152Z"}` |
| A-7 | Re-Chainer extends the chain over the tail (lock acquired and released) | PASS | `{"updates":"6","halt":"false","hashed_rows":14,"total_rows":14,"lock_after":"","status":"ran_at=2026-12-04T11:20:19.086Z updates=6 halt=false oldest_unhashed=2026-12-04T11:20:10.406Z"}` |
| A-8 | Verify after re-chaining -> PASS covering every hashed row | PASS | `{"result":"PASS","rows_verified":"14","hashed_rows":14}` |
| A-9 | One field edited in data row 3 -> FAIL at that row, Telegram alert, FAIL recorded in config | PASS | `{"result":"FAIL","first_broken_sheet_row":"4","telegram_alerts":1,"config_status":"FAIL at 2026-12-04T11:20:24.940Z"}` |
| A-10 | LIMITATION: whole chain rewritten from genesis by someone with write access -> PASS (not detected) | PASS | `{"result":"PASS","note":"expected: the chain alone cannot detect a consistent full rewrite"}` |
| A-11 | Same rewrite with an externally recorded anchor hash -> FAIL_ANCHOR_NOT_FOUND (rewrite detected) | PASS | `{"result":"FAIL_ANCHOR_NOT_FOUND","anchor_hash_prefix":"e0cf8e"}` |
| A-12 | Master switch OFF -> Verify halts at its first gate, emits a halt event, writes no verification status | PASS | `{"verification_result":null,"last_event":"workflow.halted_by_master_switch"}` |
| A-13 | Two rows with the same timestamp but different event types -> Re-Chainer hashes each row in place; Verify PASS | PASS | `{"http":204,"rows_with_that_timestamp":2,"hashed":2,"rechainer_updates":"2","verify":"PASS","first_broken_row":null}` |
| A-14 | Two rows that are exact duplicates -> Re-Chainer halts before them, writes no hash there, and sends the HALT alert | PASS | `{"http":204,"duplicate_rows":2,"hashed":0,"status":"ran_at=2026-12-04T11:20:43.222Z updates=0 halt=true oldest_unhashed=2026-12-04T11:20:40.039Z","telegram_alerts":1}` |
