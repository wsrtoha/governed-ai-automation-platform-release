# Case Study 05 – Attributing host memory pressure before "fixing" it

**1. Problem.**
- A host monitoring session recorded 219 MB of available physical memory (99.3% load), the worst pressure ever seen.
- Earlier, an unexplained overnight death of the WSL VM had been loosely attributed to memory pressure from the local LLM.

**2. Operational impact.** There was a risk of host instability, and pressure to "do something": raise the WSL memory cap, or unload the local model at night.

**3. Initial hypothesis.** The local LLM container and the overnight backup were the memory consumers.

**4. Investigation and evidence.**
- An overnight capture of 29,003 samples covered the backup window. During the backup the minimum available memory was about 7.5 GB, so the night was never the danger.
- The global minimum of the capture occurred mid-morning, under active browser use.
- Process attribution showed browsers using 8.8+ GB, more than the whole WSL stack. The local LLM runs inside the WSL VM, whose memory cap bounds how much the whole stack can take from the host. The cap limits allocation; it does not make the VM's usage free for the host. The measured excess came from browsers outside the VM.

**5. Decision.**
- **Do not raise the WSL cap.** It would increase host pressure, which is the wrong direction.
- **Do not build a night-time model unload.** It would mainly free memory inside the VM, while the measured pressure came from outside it, during the day.
- **Fix the actual cause:** browser hygiene.

**6. Implementation.** Standing tabs were replaced with bookmarks, browsers restarted, and Chrome's memory saver set to maximum.

**7. Verification.** Host memory load fell from 89% to 64%, browsers used under 2 GB combined, and about 11–12 GB was free.

**8. Measured outcome.** Two engineering changes were avoided (a cap change and an unload mechanism) because measurement showed they would not help.

**9. Lessons learned.** Attribute before you fix. The most plausible culprit (the LLM) was wrong, and the plausible fix would have made things worse.

**10. Enterprise applicability.** Capacity analysis, avoiding the wrong optimization, and evidence-based change control.
