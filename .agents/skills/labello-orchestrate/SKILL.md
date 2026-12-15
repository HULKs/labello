---
name: labello-orchestrate
description: Plan or coordinate dependent Labello changes, parallel implementation tracks or combined PR verification.
---

# Coordinate delivery

Use the [requested endpoint](../../../docs/verification.md#workflow-scope)
to decide which work to start. Planning alone authorizes no implementation.
For issue-free work, take requirements from the brief.

Follow [parallel development](../../../docs/parallel-development.md) for
track allocation, dependencies and combined testing. Keep changes together
when an intermediate state would be unsafe. Sequence conflicting edits and
identify which work can proceed independently.

When parallel implementation is authorized, give each writer an isolated
worktree, pinned base, scope, dependencies, checks and publication authority.
Keep one writer per worktree and one local browser suite at a time.

Track the base and head of each PR with its evidence, checks, review and
open findings. Confirm remote revisions on resumption. Route blockers to
their owners promptly and keep independent work moving.

For group testing, freeze the inputs, verify the integrated revision and
rebuild after changes. Retain each PR's own checks. For authorized merges,
follow [dependency order](../../../docs/parallel-development.md#merge-order)
and verify the target before advancing dependents.

Give one consolidated handoff with the tested revisions, results, unresolved
risks and remaining dependencies.
