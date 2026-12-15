---
name: labello-verify-change
description: Independently assess a Labello change against its original requirements for an acceptance or integration verdict.
---

# Independently verify a change

Review without modifying the implementation, PR or project. Reconstruct the
contract from the issue, material comments or user brief. Treat the author's
report as claims to test. Record the base and head SHAs and inspect the
full merge-base diff. For a PR, confirm both revisions remotely.

Choose a safe way to inspect the exact revision without disturbing other
work. Run Git-dependent checks only in a clean checkout pinned to the reviewed
head. An archive supports source inspection. A check that examined no files
provides no evidence.

## Challenge the change

Map each criterion to its production path, evidence and result. Look for ways
a test could pass while the real workflow fails. Check whether regression
coverage distinguishes the original defect from the fix.

Complete the applicable [risk profiles](../../../docs/verification.md#risk-profiles)
and select focused failure cases. Cite matching hosted results
for broad suites. Report blockers immediately with impact, location and
reproduction evidence.

For a revision, compare both the full change and the delta since review.
Revisit findings, adjacent risks and changed assumptions. Identify evidence
that still applies and its source revision.

## Decide

Read back both SHAs and hosted `Testing`. Reassess if either revision moved.
Apply the [review and CI rules](../../../docs/verification.md#combining-review-and-ci).
Report findings first, then the verdict, acceptance matrix, commands, run
links, revisions and limitations.

- **CHANGES REQUESTED** for a material defect, unmet requirement or failed
  required check.
- **REVIEW PASSED — CI PENDING** when only running hosted checks remain.
  State explicitly whether success on the same revisions completes acceptance.
- **NOT VERIFIED — MISSING EVIDENCE** when evidence is unavailable or inconclusive.
- **VERIFIED** when all criteria have evidence and required checks passed
  on the current revision.

Only VERIFIED maps to APPROVE. For BLOCK, distinguish defects from missing
evidence. The publisher confirms assignments and project status after CI.
