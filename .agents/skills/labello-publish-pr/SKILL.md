---
name: labello-publish-pr
description: Verify and publish a scoped Labello change, or carry its PR through exact-head Testing and the requested review handoff. Supports linked issues and issue-free roadmap packages on integration branches.
---

# Publish a Labello change

## Establish scope and destination

Read the brief for the target branch, acceptance criteria, implementation
owner and requested draft or ready state. For a roadmap package, read its row
and dependencies in `docs/archive/plans/frontend-rewrite/roadmap.md` and the
applicable decisions. An issue-free integration PR takes its contract from
the user or orchestrator. Target the named integration branch.

Inspect the working tree, index, commits and complete diff against the real
base. Match each hunk to a requirement. Keep unrelated work in place and out
of the PR. If a mixed change cannot be isolated safely, report the paths and
the ambiguous requirement. In unattended work return the concern or blocker
in the final result so the orchestrator can resolve it.

Use a branch named `<type>/<description>`. Check its upstream and any existing
PR before pushing. Use the existing PR for updates. Never force-push without
explicit authorization.

## Verify the revision

Fetch the target and record its SHA. For stacked work use the actual parent.
Run `./scripts/verify.sh changed <base>` against that ref and complete the
selected manual checks in [verification](../../../docs/verification.md).
Recheck the comparison if the base or scoped diff changes. After a clean
canonical run, use the [correction rules](../../../docs/verification.md#rechecking-a-correction)
for eligible follow-up commits. For a web-only
change, `changed` leaves the broad browser suites to hosted `Testing`. Add
the focused journeys and the production-route regression from
[local browser runs](../../../docs/verification.md#local-browser-runs) with
`./scripts/verify.sh browser`. Don't start a second local browser suite
while one runs. The shared lock queues it anyway.

Freeze the revision once verification starts. A blocking finding restarts
verification after the fix. Record a separable finding, such as polish or a
new request, for a follow-up instead of adding it to the verified scope.

Map each acceptance criterion to a test, inspection or artifact. Record exact
commands, results, regression coverage, limitations and any omitted checks.
For visual changes collect reviewer-accessible captures from the verified
revision following the [visual evidence rules](../../../docs/verification.md#visual-evidence-in-pull-requests).
Refresh captures after edits that change what they show.

Inspect the staged diff and all commits that would reach the PR. Exclude
secrets, runtime datasets, generated distributions and sensitive diagnostics.
Commit only the intended scope. Verify the clean commit before pushing and
record the full pushed head SHA. Use the [local evidence record](../../../docs/verification.md#local-evidence-record)
to assemble and check the PR body. Review the rendered result for redaction,
accuracy and missing evidence before publication.

## Publish and check CI

Fill the [PR template](../../../.github/pull_request_template.md) with the
contract, ownership path, evidence, base SHA, risks and worktree integrity.
Use the package identifier or linked issue as applicable. Mark irrelevant
checklist items inapplicable and explain why. Include the visual evidence
when opening the PR. Check that the remote base and head match.

For a request to package changes or open a PR, publish a new draft marked
**Awaiting CI**, read back its state and finish. Never convert an existing
ready PR to draft without authorization. Wait for hosted `Testing` on the
exact pushed head only for an end-to-end issue, a ready-for-review handoff,
or a brief that requests the wait.

When the request includes independent acceptance, start
[independent review](../labello-verify-change/SKILL.md) on the published
revision while CI runs. Include the original brief, reviewed base and head,
evidence and prior findings. Follow the
[review and CI rules](../../../docs/verification.md#combining-review-and-ci)
for conditional decisions. Route blockers to implementation immediately.

- An earlier success is stale. Pending is not green. On a head change inspect
  the new diff and verification evidence before following the new check.
- On failure inspect the failing job. If you own implementation, fix the
  in-scope cause, repeat verification, update the PR and gate the new SHA.
  Otherwise report the failed job, run link and head to the owner.
- Report a missing, cancelled or inaccessible check when no run or safe retry
  remains available. Preserve the PR state and identify the missing evidence.

## Read back the handoff

After green CI, keep the draft or mark it ready as the brief directs. Never
add or remove requested reviewers. Apply status, iteration and assignment
updates only for an existing linked issue or project item and only within
the request's authorization. For an authorized issue handoff assign the
PR author to the linked issue and PR and move applicable items to `In review`.
An issue-free package needs no new issue or project item.

Read back the PR URL, base, current head, draft state, reviewer requests,
and any metadata changed. Verify the successful check still belongs to that
head before reporting green. Record partial metadata writes and repair the
existing items within scope. Update the handoff checklist to match read-back.

Report the URL, head SHA, check result and requested endpoint. Independent
acceptance and merge belong to the separately authorized reviewer and merger.
