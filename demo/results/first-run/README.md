# Earlier runs, kept as evidence

- `demo_b_results.*`: first run of Demo B (2026-12-04) against Approval Callback Handler v2.5.6 and Approval Gate v2.0.13, before their fixes.
- `demo_a_results_rechainer_v2_5.*`: Demo A against Audit Chain Re-Chainer v2.5, before its fix (control run, 2026-12-04): A-13 and A-14 are FINDINGs.
- `demo_d_results_dsc_v1_13_2.*`: the current Demo D scenario against Document Sensitivity Classifier v1.13.2 and Bridge Sender v1.1, before their fixes (control run, 2026-12-04, `DEMO_ALLOW_FINDINGS=1`): 12 FINDINGs (D-6, D-9, D-38..D-47; D-41: sender names of sensitive letters were in cloud requests). One step FAILs because it describes the new design rather than a defect of the old one: D-8 (the old version resolved the abbreviated sender through the cloud matcher). D-48 passes there: the repeated call came with the new egress table.
- `demo_d_results_v0_9_2.*`: the earlier Demo D scenario (41 steps) against the same superseded versions, as recorded in package v0.9.2: D-40 FINDING, D-9 recorded as a LIMITATION pending the privacy ruling.

See ../../README.md.
