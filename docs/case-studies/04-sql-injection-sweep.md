# Case Study 04 – SQL injection through string-built queries, found by a mangling bug, closed across the inspected stack

**1. Problem.**
- After a routine change, every non-canary SMS insert in the SMS intake workflow failed with a PostgreSQL syntax error near `$`.
- The investigation then showed the insert was built by string interpolation with dollar-quoting **inside** an n8n expression.

**2. Operational impact.**
- **Correctness:** SMS ingestion broke.
- **Security:** raw inbound SMS text was interpolated into SQL. Anyone able to send an SMS to the gateway number could have injected SQL, because a body containing `$'` would splice part of the query into itself. The exposure existed from the first version of the workflow.

**3. Initial hypothesis.** A quoting bug in one node.

**4. Investigation and evidence.**
- **Root cause.** n8n substitutes resolved expression values through JavaScript string replacement. Sequences such as `$$`, `$&` and `` $` `` in a *value* are rewritten, so `$$` collapsed to `$`. This is platform behavior, not a PostgreSQL issue.
- **First fix, partial.** It parameterized one of the workflow's three SQL-writing nodes. A register entry calling the class closed would have been a **false closure**, so it was kept open.
- **Wider sweep.** It found the same class in another workflow (SMS Processor), carrying model-extracted fields into SQL. In total, 5 of 13 local workflows carried interpolation.

**5. Decision.** A standing rule: never build SQL or any structured query by string interpolation. Use query parameters (`$1..$n`) only. "String-built SQL" was added as a mandatory point in the review checklist applied to every build.

**6. Implementation.** Every SQL-writing node was rebuilt with static queries and `queryReplacement` parameters. SQL-string construction was removed from the Code nodes entirely (typed fields only).

**7. Verification.**
- **Artifact check against the deployed workflow:** no PostgreSQL node keeps `{{ }}` in query text, and no Code node builds SQL.
- **Runtime check:** a controlled message passed through the parameterized path in production on 2026-07-29.
- Closure was issued by the governance owner, not by the builder.

**8. Measured outcome.** Both injection findings are closed and verified against deployed artifacts. The closure applies to the nodes inspected in the deployed workflows on the verification date. From then on the class is held by a standing rule and a review checklist for every build, not by a permanent guarantee.

**9. Lessons learned.**
- A correctness bug can be the visible edge of a security defect.
- Closure criteria scoped to one workflow can be correct and still miss the class.
- Verify the deployed artifact, not the fix report.

**10. Enterprise applicability.** Secure low-code governance, injection risk in workflow platforms, defining closure criteria, and separation of duties between builder and approver.
