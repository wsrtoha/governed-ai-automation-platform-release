# Case Study 02 – Unattended recovery of the self-hosted stack in about six minutes

**1. Problem.** If the WSL VM stopped, nothing restarted it reliably. An earlier Task Scheduler "repeat every N minutes" watchdog silently went dormant.

**2. Operational impact.** The local stack (document processing, SMS channel, local LLM) stayed down until someone noticed, and physical intervention is not always possible.

**3. Initial hypothesis.** A scheduled repeat trigger was enough supervision.

**4. Investigation and evidence.**
- The Task Scheduler operational log showed **zero launch events** after one suppressed repetition. "Do not start a new instance" combined with a long-lived action can leave the repeat series permanently dormant.
- Starting WSL directly with `wsl -d Ubuntu` also produced a worse failure state: WSL up, storage virtual disks *not* mounted, Docker showing zero containers. It looks like data loss but is not.

**5. Decision.**
- **One sanctioned start path:** a script that mounts the disks, runs `mount -a`, starts Docker and holds a keepalive. Every start path must go through it.
- **Supervision in a standalone loop process**, not in scheduler repetition.

**6. Implementation.**
- At logon, a one-shot task starts a PowerShell loop.
- Every 5 minutes the loop checks whether the distribution is running. If it is not, it launches the start script non-blocking, so the keepalive never blocks the loop.

**7. Verification.** A deliberate `wsl --shutdown` on 2026-07-19 was rebuilt unattended, with correct mounts, within one cycle. The nightly recycle has restored the stack daily since 2026-07-24.

**8. Measured outcome.** In the deliberate test, recovery took **about 6 minutes** (5-minute check interval plus start time) with no human involved. It is an observed result and a design estimate, not a guaranteed recovery time.

**9. Lessons learned.**
- Supervision must not depend on the scheduler's repetition semantics.
- Diagnostic commands can change state: `wsl -d` *starts* the VM.
- Name the misleading failure states, so they are not misdiagnosed under pressure.

**10. Enterprise applicability.** Designing self-healing for edge or branch hosts, defining one authoritative start path, and documenting failure signatures for on-call staff.
