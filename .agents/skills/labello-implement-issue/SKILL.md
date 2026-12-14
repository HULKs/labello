---
name: labello-implement-issue
description: Implement a filed HULKs/labello issue from acceptance criteria through publication, CI fixes and the review handoff.
---

# Implement a Labello issue

Read the issue, material comments, linked work and applicable normative docs.
Confirm the issue is actionable. Record the base branch, current issue status,
authorized project updates and the endpoint. Use the assigned worktree and
a task-scoped `<type>/<description>` branch. Preserve unrelated edits.

For authorized lifecycle updates on existing project items, record the original
metadata and set the issue to `In progress` before editing. Keep it there
through publication and CI fixes. On cancellation restore the recorded status
and other metadata changed by this workflow. Keep the PR draft and report
the remote read-back, including any restoration that failed.

## Implement against the acceptance matrix

- Map each criterion to observable behavior, the owning production path,
  affected callers and evidence. Include relevant negative and failure cases.
- Reproduce the defect or establish how the base violates the contract. Trace
  the production route before choosing the narrowest owner that can fix it.
- Carry contract changes through affected domain, storage, transport and UI
  callers. Preserve replay, compatibility, authorization and redaction rules.
- Follow [Labello frontend design](../labello-frontend-design/SKILL.md) for
  web UI changes. Update the normative docs for changed behavior.
- Add the smallest test that detects the original failure. Record its result
  and how it distinguishes the fix. Resolve each acceptance row against
  the final diff. Report a material unresolved product decision with the
  affected criterion when working unattended.

## Publish and hand off

Use [publish a Labello PR](../labello-publish-pr/SKILL.md) for verification,
publication and the CI loop. Own in-scope implementation fixes. The issue
handoff moves authorized existing items to `In review` after exact-head
Testing succeeds. Report the PR, head SHA, acceptance evidence and status.

When independent acceptance is requested, start it alongside CI on the
verified draft. Supply the original issue, evidence and pinned revisions.
Independent acceptance requires a separate reviewer using
[verify a Labello change](../labello-verify-change/SKILL.md). Leave merge,
closure and the transition to Done to the authorized owner.
