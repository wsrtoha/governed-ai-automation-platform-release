# Operational Reliability and Disaster Recovery

The self-hosted half runs on a single, power-limited laptop. That is the main reliability constraint. Everything below exists because of a specific failure that was observed.

## Detection

| Signal | Mechanism |
|---|---|
| Host or stack down | The local stack writes an hourly beacon; the cloud SMS Channel Watchdog alarms on staleness. The alarm names the host and the duration, and the watchdog sends a recovery notice |
| SMS path broken | A daily canary message (SIM to SIM) is checked by a fail-closed recognizer |
| Workflow error | Error workflows on both substrates: the record is written durably before any alert is attempted; anti-spam with suppression counts |
| Handled errors that hide faults | Standing rule: every handled-error branch must self-alert or feed a throughput monitor. Swept across the stack |
| Message-bus health | Ledger plus hourly health report |
| Audit integrity | Weekly hash-chain verification and on-demand `/verify_chain` |

## Recovery (self-hosted stack)

| Failure | Recovery | Evidence |
|---|---|---|
| WSL VM dies | A supervision loop checks every 5 min and runs the single sanctioned start script (mount disks → start Docker → keepalive). **About 6 minutes, unattended, observed in a deliberate test.** This is a design estimate, not a guaranteed recovery time | Deliberate `wsl --shutdown` test, 2026-07-19 |
| Windows-side relay exhaustion after ~24 h | A daily early-morning recycle bounds relay uptime; the stack is back within minutes | First production cycle verified 2026-07-24 |
| Docker starts before storage is mounted (cold boot) | systemd `RequiresMountsFor` drop-in | Passed unattended reboots, closed 2026-08-15 |
| Machine powers off | Daily BIOS auto-on; sleep disabled | Partially verified; post-crash auto-on remains an open item |
| Repeated dirty shutdowns under load | Thermal mode changed from Ultra Performance to Optimized; trims transient peaks | 33 days with zero dirty shutdowns after the change (record as of 2026-09-05) |

## Backup layers

1. **Nightly:**
   - full PostgreSQL dump (all databases and roles), media, compose file, configuration;
   - stored on a local drive (14 days) and in encrypted cloud storage (30 days).
2. **Weekly:** export of the Linux distribution.
3. **Weekly disk images:**
   - the data SSD to a RAID-1 NAS;
   - the system SSD to the NAS and to a local drive;
   - validated after creation.
4. **Recovery documentation.** The substrate reference doubles as the DR runbook. A copy is kept in encrypted cloud storage.

**Key management.** The n8n credential encryption key is stored in two independent locations. Without it, a perfect database dump cannot restore credentials.

**Not yet done.** A full bare-metal restore from image has never been performed. Validation covers archive integrity only.
