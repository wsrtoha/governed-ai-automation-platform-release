# Case Study 03 – A cold-boot race between Docker and storage mounts

**1. Problem.** After some reboots the disks were correctly mounted (`df` showed both devices), yet Docker reported **zero containers**.

**2. Operational impact.** It looked like total data loss after a reboot, with silent downtime until someone looked.

**3. Initial hypothesis.** The disks failed to mount (the known failure state from case study 02).

**4. Investigation and evidence.**
- The mounts were present, so the known failure state did not apply.
- systemd starts Docker in parallel with `mount -a`, and the fstab `nofail` option removes any ordering. On a cold boot, Docker could initialize on the *empty* mount point before the real disk arrived. Warm restarts always won the race, which is why it had gone unnoticed.

**5. Decision.**
- **Immediate:** `service docker restart` re-reads the data root over the real disk.
- **Permanent:** make Docker refuse to start until both mounts exist.

**6. Implementation.** A systemd drop-in for `docker.service` with `RequiresMountsFor=` on both mount points. It applies to every start path.

**7. Verification.** Unattended Windows Update reboots on 2026-08-11 exercised the cold path with nobody watching. The stack ran for the following four days without the race recurring. Closed 2026-08-15.

**8. Measured outcome.** The race did not recur. A further benefit: a bare start now fails *loudly* ("docker not running") instead of producing a silent empty stack.

**9. Lessons learned.** "Up" is not "healthy". Make dependencies explicit in the init system, and prefer loud failure to a silent empty state.

**10. Enterprise applicability.** Service dependency ordering, boot-time race conditions, and turning silent degradation into a detectable failure.
