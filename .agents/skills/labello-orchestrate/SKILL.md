---
name: labello-orchestrate
description: Coordinate a Labello batch of issues or issue-free changes across worktrees, dependent PRs, CI and independent review. Use for multi-item delivery or planning through a requested endpoint.
---

# Coordinate a Labello batch

Read [parallel development](../../../docs/parallel-development.md) and
[workflow scope](../../../docs/verification.md#workflow-scope). Record the
requested endpoint and target branch. A plan ends with the plan. A request to
publish drafts ends at Awaiting CI. A request to merge includes fixing blockers
and checking the result on the target branch. Keep deployment separate.

## Divide the work

Build one short table for the batch. Give each row its acceptance criteria,
production owner, dependencies, shared files, writer, PR base and focused checks.
Use the issue and material comments when present, otherwise the user's brief.
Split where changes can be reviewed and shipped independently. Keep coupled
changes together when the intermediate state would be unsafe. Record the
intended order for shared edits before assigning writers.

Use isolated worktrees when parallel implementation is authorized. Give each
writer the applicable rows, pinned base, boundaries, test obligations and
publication authority. For filed issues use
[issue implementation](../labello-implement-issue/SKILL.md).
Reserve shared browser capacity for one local suite at a time. Capture relevant
before states before replacing the baseline.

## Keep the batch moving

Track each PR's base and head SHAs, dependencies, checks, review verdict,
open findings and evidence links together in the handoff. On resumption
compare that record to the remote PR before acting on a notification.

- Follow [publication](../labello-publish-pr/SKILL.md) for each PR. When the
  endpoint includes acceptance, start [independent review](../labello-verify-change/SKILL.md)
  alongside CI. Give the reviewer the original requirements and evidence.
- Route each blocker to its writer as soon as it arrives. Combine related
  findings into the next revision. Preserve completed evidence and identify
  affected criteria for the independent re-check. Keep unrelated tracks moving.
- Follow the [merge order](../../../docs/parallel-development.md#merge-order)
  and [review gates](../../../docs/verification.md#artifact-safety-and-review-gates).
  Verify the merged tree and refresh dependent bases before advancing.
  Leave unresolved work explicit if authorization or access runs out.

Consolidate progress across tracks. Surface material decisions and blockers
promptly. Report milestones, verified changes, limitations and the next
dependency. Group routine job and agent notifications.
