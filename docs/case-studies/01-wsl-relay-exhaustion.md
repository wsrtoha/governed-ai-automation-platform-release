# Case Study 01 – A failure that looked like n8n crashing but was not

**1. Problem.** The local n8n and document UIs periodically refused connections. Every Windows-side `wsl.exe` command failed with `Wsl/Service/0x80072747` ("socket lacked sufficient buffer space / queue was full").

**2. Operational impact.** The local half of the system appeared to be down: no UI, no admin commands. The symptom read as "n8n keeps crashing".

**3. Initial hypothesis.** Application crashes or container failure.

**4. Investigation and evidence.**
- From an Ubuntu terminal that was *already open*, `docker ps` showed every container healthy, so the containers were not the problem.
- The rest was diagnosis by elimination (2026-07-21):
  - Linux sockets clean (69 TCP, 0 TIME_WAIT);
  - dynamic ports fine (449 of 16,384);
  - memory fine;
  - WSL up to date.
- The failure correlated with roughly 24 hours or more of relay uptime. The relay internals cannot be inspected.

**5. Decision.** Treat it as a Windows-side WSL relay resource-exhaustion problem and **bound the relay's uptime**, instead of chasing an internal fix that could not be observed.

**6. Implementation.** A scheduled daily recycle (`wsl --shutdown`) in the early morning, after the nightly backup and before daytime use. The supervision loop (case study 02) rebuilds the stack.

**7. Verification.** First production cycle on 2026-07-24: task result 0, stack rebuilt within minutes.

**8. Measured outcome.** No recurrence of the relay-exhaustion signature is recorded in the operations reference through its latest revision (2026-09-05). A recurrence at under 24 h uptime would falsify the hypothesis, and the next suspects (network filter drivers, interval-workflow socket accumulation) are written down in advance.

**9. Lessons learned.**
- Verify from *inside* the failure domain before believing an outside symptom.
- When a component cannot be inspected, bound its exposure and state in advance what would falsify the hypothesis.
- A daily recycle wipes volatile kernel logs, so log checks must be timed inside the window they claim to cover.

**10. Enterprise applicability.** Diagnosing layered virtualization (host / VM / container), separating control-plane failure from workload failure, and making falsifiable operational decisions under limited observability.
