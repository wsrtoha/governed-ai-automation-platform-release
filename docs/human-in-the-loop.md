# Human-in-the-Loop Design

## Mechanisms

1. **Approval Gate (pull).** A Telegram approve/reject message, a timeout tied to business hours, an audited decision and an override path. Workflows with higher-risk external effects (task creation from email, sending a draft reply) call it. Not every external effect is gated: tier-0 actions are an audited bypass, and the Bridge Reader creates Google Tasks from paper mail directly (Demo D, D-28).
2. **Master Switch (stop).** One command halts the scheduled cloud workflows that implement the gate, at their first node; documented exceptions are listed in security-and-privacy.md. A separate SQL switch does the same on the local stack.
3. **Operator-visible queues.** Classification feeds three queues (manual review, my active items, waiting on others) that the operator reads instead of raw mail.
4. **Alarms on reviewer disagreement.** When the second-model reviewer concludes that a suppressed email should have been a task, the operator gets a Telegram alarm with the reason.
5. **Manual control of irreversible actions.** Anything that cannot be undone (for example, a submission to a third party) stays outside automation entirely.

## What the operation taught

- **The approval prompts went unanswered.** In one measured period, approval requests were triggered 21 times with zero grants, and a draft-reply module was never opened. Pull-based approval surfaces were technically correct but did not fit how the single operator actually works.
- **The design response.** Later features were designed as **push, zero-interaction** summaries: scannable in about 30 seconds and ordered by consequence. Success is measured by whether flagged items change status within 48 hours, not by taps or acknowledgments.
- **The lesson for enterprise work.** Human-in-the-loop controls must be designed around the reviewer's real behavior and measured. An approval gate nobody uses is a silent bypass waiting to happen.
