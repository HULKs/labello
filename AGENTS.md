# Working on Labello

Labello is a filesystem-backed image annotation system with a Rust/Axum API
and a Svelte 5 client. This rewrite is an undeployed candidate until the
[release gates](docs/deployment.md#release-gates) are signed off.

## Scope and authority

Follow the user's requested endpoint. Explicit user instructions take precedence
over repo and skill defaults. Resolve routine decisions from the code and task.
Ask only when a missing decision affects scope or correctness, or permission is
missing. If a repo rule requires a pause, cite the file and quote the rule.

Check Git status and the relevant diff before editing. Preserve unrelated work.
Trace the affected behavior to its owner and cover nontrivial changes with a
regression test. Treat auth, import, event, schema and migration changes as
high risk regardless of diff size.

## When to use repo skills

- [Draft or file an issue](.agents/skills/labello-new-issue/SKILL.md)
- [Implement a filed issue](.agents/skills/labello-implement-issue/SKILL.md)
- [Design, implement or critique web UI](.agents/skills/labello-frontend-design/SKILL.md)
- [Publish or ready a PR](.agents/skills/labello-publish-pr/SKILL.md)
- [Independently verify a change](.agents/skills/labello-verify-change/SKILL.md)
- [Coordinate delivery](.agents/skills/labello-orchestrate/SKILL.md) when
  separate changes need dependency management, delegated implementation or
  combined verification. A list of questions or one change across several
  files needs no orchestration.

## Current behavior and ownership

Code and tests establish current behavior. A route, enum, issue or archived
plan alone cannot establish support. Use the [documentation index](docs/README.md)
to find the relevant contract. Update it alongside behavior changes, including
[README limitations](README.md#current-limitations) and
[known limits](docs/limitations.md) when support changes. Preserve the archive
as history. Keep owner, status, date and revision headers out of Markdown.

Before moving behavior between layers, check the [architecture](docs/architecture.md),
[workflow policy](docs/workflow-policy.md) and affected contracts.

- `labello-domain` owns pure validation, transitions and replay.
  `labello-storage` owns filesystem transactions, locks and recovery.
  Keep transport types and I/O out of domain policy.
- `labello-api` validates untrusted input, authorizes requests and maps public
  errors. `labello-server` composes services. Carry [HTTP changes](docs/api.md)
  through `labello-contract`, the API and web callers. The client consumes
  generated types through `src/lib/api/contract.ts`.
- In the [web client](docs/ui-ownership.md), one coordinator per tab owns
  leases and commands. Editors change drafts. Drop account-scoped reads on
  session changes. Browser caches and drafts have no workflow authority.

## Data integrity

One server process owns each datasets root. Locks and caches are process-local.
Read the relevant contract before changing these flows.

- [Persistence](docs/persistence.md) defines artifact authority, schema upgrades
  and writer admission. Preserve BLAKE3 image identity, stable IDs and duplicate
  paths. Check historical decoding, replay, snapshots and interrupted recovery.
- [Event history](docs/event-history.md) is authoritative in append-only
  per-image `events.jsonl`. Under the image lock, reload exact state, validate
  and simulate the whole batch, append it, replay to update `state.json`, then
  invalidate derived caches. Preserve replay at every event boundary.
- [Import](docs/import.md) verifies a complete new dataset before atomic
  no-replace publication. Keep imported and migrated annotations reconstructable
  with provenance and coverage. Respect [export preservation and loss](docs/export.md)
  for capture, delivery, recovery and round trips.
- The [prelabel contract](docs/prelabels.md) governs inference, hints, reset and acceptance.
  Distinguish browser reports from server execution evidence.
- Follow [deployment](docs/deployment.md) for release code, workflows, assets,
  rollout and rollback.

## Safety

Preserve dataset roles, separate annotator and reviewer permissions, exact
assignment ownership and bootstrap restrictions. Keep OAuth state and flow
cookie validation, HttpOnly sessions, CSRF and exact credentialed CORS origins.
Use one consistent OAuth hostname. Local admin login is for loopback development only.

Apply [redaction rules](docs/operations.md#redaction) to logs and evidence.
Use route templates, safe IDs, bounded categories and aggregate counts. Keep
credentials out of arguments, URLs, fixtures, examples, captures and tracked files.

Live tests and manual sessions mutate assignments. Use disposable data.
Protect existing datasets, managed state and `labello.server.toml`. Keep them,
secrets and generated build or test outputs out of commits. Change Cargo and
npm lockfiles only with their dependency graphs.

## Verification

Read-only analysis needs no build. For changes, run focused checks during
development and verify the final scope from the repository root.

```sh
./scripts/verify.sh changed origin/main
```

Use the actual parent for stacked PRs. Complete the selected
[risk profiles](docs/verification.md#risk-profiles), including manual checks.
Report unavailable checks and unclassified paths as incomplete. Repeat checks
when the revision, base, a failure or an unresolved risk warrants it.

For web changes, exercise the production route in Chromium against the
[UI acceptance criteria](docs/ui-design-guidelines.md#verification). Run one
[local browser suite](docs/verification.md#local-browser-runs) at a time.
Emulation cannot establish physical device or screen reader support.

## Git and handoff

Ordinary edits and analysis do not authorize commits. A commit request alone
authorizes only a local commit. PR publication and end-to-end issue implementation
authorize scoped commits, pushes and draft PRs. Stage only task files.
Follow [workflow scope](docs/verification.md#workflow-scope)
for the requested handoff. Preserve reviewer requests.

Ready for review requires successful hosted `Testing` on the current PR head
and the authorized handoff. Acceptance, merge and issue closure each require
authorization, green CI and [independent review](docs/verification.md#artifact-safety-and-review-gates).
Implementers cannot accept their own work.

For checkout updates, fetch and inspect divergence first. Prefer fast-forward,
then rebase unpublished local commits where safe. Preserve local changes and
merge topology. Never rewrite published history without explicit permission.
Use temporary branches for test merges. Prefer squash for authorized PR merges
when compatible with the target.

A restart uses the existing build. For an update and rebuild, update the
intended checkout first, use its configured procedure, then verify API health,
frontend availability and the running revision when exposed.
