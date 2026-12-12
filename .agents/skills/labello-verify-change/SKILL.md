---
name: labello-verify-change
description: Independently verify a Labello issue, PR or roadmap package against its acceptance contract and exact-head CI. Use for an integration verdict or an orchestrator's APPROVE/BLOCK review.
---

# Verify a Labello change

## Pin the contract and revision

Review independently of the implementer. Work read-only by default. Keep
implementation fixes, PR mutations, reviewer requests and project updates
outside the review. Read the issue and material comments, PR brief, or roadmap
package and applicable decisions. Identify the real target branch, dependencies
and exclusions. Use the implementation report as a set of claims to challenge.

Read the remote base and head SHAs and inspect the merge-base diff. Inspect the
exact head in a detached checkout in your own clean worktree. If switching
would disturb existing work, extract a fresh source copy into a new empty
directory with `git archive <sha> | tar -x -C <dir>`. Use the archive for source inspection.
Run Git-dependent checks (`scripts/docs.py check`, `verify.sh changed` and
`classify`) only at a clean checkout root where `git rev-parse HEAD` matches
the reviewed SHA. Otherwise record them as not run. A check that inspected
zero files cannot pass. Never create extra git worktrees or remove
worktrees or files. Preserve any unrelated edits.

## Build the acceptance matrix

Give each criterion a row with observable behavior, production owner, affected
callers, evidence and a pass/fail/unverified result. Include the relevant
negative, boundary and failure cases. Trace the real route through adapters,
state, storage and transport where applicable. A fixture or mock can pass
while the production caller still uses the old behavior.

Try to falsify each material claim. Exercise the original defect and inspect
whether its regression test distinguishes the base from the head. Select
failure cases by risk, such as a stale response, retry, lost authorization,
interrupted publication or historical data. Check scope and compatibility
against the complete diff, including configuration and normative docs.

Run focused tests and the checks required by the selected profiles in
[verification](../../../docs/verification.md). Record the commands, revision,
results and environment limits. Identify any evidence taken from hosted CI.
When exact-head hosted `Testing` has passed, cite it for the broad scenario
and live suites instead of rerunning them. Rerun a broad suite locally only
to diagnose a failure or to cover a combination that no hosted run tested.
Spend the time on source review and focused regressions. Run local browser
suites one at a time through `./scripts/verify.sh browser`.

## Re-check a revision

Read the previous matrix, findings, reproduction steps and reviewed SHAs.
When the handoff cites a [delta run](../../../docs/verification.md#rechecking-a-correction),
check the original canonical revision, cumulative corrections and current
target. Verify the claimed checks independently of any local JSON status.
Check the full new diff against the original requirements. Compare old and
new heads, including changes to the base and test fixtures. Reproduce each
blocker, exercise adjacent risks and report each finding as open or resolved
with evidence. Cite the source revision of observations that remain valid
and explain why. Reopen any affected row. If the record is incomplete,
review those criteria afresh.

For changes involving cached state, exercise sequences such as denial then
outage then authorized recovery, and a delayed response across navigation
or account changes. Check the first rendered frame after each transition.

## Check the web client

Exercise affected SvelteKit routes in Chromium with Playwright. Check keyboard
reachability, visible focus, accessible names and focus restoration. Inspect
affected loading, stale, disabled and error states across the viewport and
zoom matrix in the [web README](../../../apps/labello-web/README.md).
Check visual evidence against the exact revision and the PR capture rules.
Use Vitest component and logic tests to isolate failures seen in a flow.
When the change touches session, cache, draft or loading state, check an
account switch for stale account-scoped data, draft recovery after reload or
takeover, and the first rendered frame.

## Return the verdict

Read back the current PR head and the required hosted `Testing` result. If
the head moved, reassess the diff and evidence at the new SHA. An earlier
green run or local success cannot satisfy the gate. A failed required check
blocks integration. Pending, absent, cancelled or inaccessible checks leave
the gate unverified.

For an authorized issue handoff, verify that the PR author is assigned to
both the issue and PR and both project items are `In review`. Record this
criterion in the verdict matrix. Skip it for issue-free packages.

Lead with blocking findings, affected files and impact. Include the acceptance
matrix, commands, run links, head and base SHAs, residual risks and omissions.
Return one verdict:

- `REVIEW PASSED — CI PENDING` when independent checks are complete and
  only the running hosted checks remain. Pin both SHAs and explicitly say
  whether the verdict becomes VERIFIED on their success under the
  [review and CI rules](../../../docs/verification.md#combining-review-and-ci).
  Report blockers immediately even while checks run.
- `VERIFIED` when every criterion has evidence and exact-head CI passed.
- `CHANGES REQUESTED` for incorrect, incomplete, regressive or out-of-scope
  behavior or a failed required check.
- `NOT VERIFIED — MISSING EVIDENCE` when required evidence is inconclusive
  or unavailable.

When the caller asks for APPROVE/BLOCK, use APPROVE only for VERIFIED. For
BLOCK specify whether a change or missing evidence prevents approval.
