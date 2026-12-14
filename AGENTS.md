# AGENTS.md

## Project

Labello is an image-annotation system with a Rust/Axum API, a Svelte web client
and filesystem-backed persistence. The root
workspace uses Cargo resolver 3 and Rust edition 2024.

The current product supports bounding-box and skeleton/keypoint annotation,
approval review and reviewer correction, task/class/tutorial/role/keybinding
administration, filesystem ingestion, statistics, snapshots, explicit
YOLO/COCO ground-truth import, original-image detection/pose export, and guided
box-to-skeleton migration. It remains under active development; do not infer
support from an enum, route, DTO, or target requirement alone.

This tree is the rewrite candidate and is not deployed. Its
[release gates](docs/deployment.md#release-gates) are open; describe it as a
candidate until they are signed off.

## Sources Of Truth

Use documentation according to its status:

- Code and tests are the source of truth for current behavior.
- `README.md` is the current setup, supported-feature, and limitation overview.
- `docs/README.md` indexes current documentation; `docs/wiki.md` defines wiki
  publication and the archive boundary.
- `docs/api.md` is the current internal/unversioned HTTP route and access
  contract.
- `docs/persistence.md` is the current on-disk authority, compatibility,
  recovery, and repair contract.
- `docs/event-history.md` defines workflow event replay and historical
  compatibility; read it before changing persisted workflow events.
- `docs/configuration.md`, `docs/import.md`, and `docs/operations.md` define
  server configuration, import behavior, and operational/security rules.
- Read `docs/prelabels.md` before changing inference, retained hints, reset, or
  accepted-prediction provenance.
- Read `docs/export.md` before changing export selection, capture, delivery,
  recovery, or round-trip behavior. It defines the preservation/loss contract.
- `docs/deployment.md` owns release publication, deployment transactions,
  rollback, and rollout verification. Read it before changing release or
  deployment code, workflows, or assets.
- `docs/ui-design-guidelines.md` and `docs/ui-ownership.md` define current UI
  acceptance and implementation ownership.
- `docs/archive/` retains all plans, feature drafts, and historical records.
  These are excluded from the wiki and are not current behavior references.
- [GitHub issues](https://github.com/HULKs/labello/issues) track planned work;
  the maintainer-only [Labello project](https://github.com/orgs/HULKs/projects/12)
  carries workflow metadata. Neither is a supported-behavior contract.
- `docs/archive/labello.md` is target product intent and may describe
  unimplemented behavior.

When behavior changes, update the relevant normative current document in the
same change after checking the complete affected flow against code and tests.
Keep document owner, status, date, and revision metadata out of Markdown; Git
records document history. Preserve archived material as historical records.

## Repository Map

- `crates/labello-domain`: shared identifiers, geometry, tasks, annotations,
  events, versioned wire types, replay, review, migration, prelabel,
  keybinding, and statistics policy.
- `crates/labello-storage`: filesystem repositories, ingestion, assignment and
  review transactions, completion projections, statistics, snapshots,
  keybindings, schema migration, import, and export.
- `crates/labello-contract`: wire DTOs and the generated TypeScript contract for
  the web client.
- `crates/labello-wire`: retained transport DTOs and schemas.
- `crates/labello-api`: Axum router, sessions, OAuth, CSRF/CORS, authorization,
  request limits, workflow/admin/import handlers, and safe error mapping.
- `crates/labello-inference`: ONNX preprocessing, decoding and native execution.
- `apps/labello-server`: configuration, logging, import-service composition,
  shutdown wiring, and the Tokio/Axum executable.
- `apps/labello-web`: the Svelte 5 and TypeScript web client. It owns its npm
  lockfile and consumes the generated contract through `src/lib/api/contract.ts`.
- `tools/labello-deploy`: release verification and deployment transactions.
- `deployment/`: release images, guest setup, Caddy, and systemd assets.
- `assets/`: the licensed font used by the offline export reader.
- `docs/`: current guides and references; `docs/archive/` holds non-current
  material outside wiki publication.

Keep dependencies flowing from domain types toward storage, then the API, then the
server. Keep HTTP, filesystem and browser concerns out of `labello-domain`.

## Ownership Boundaries

- Domain `state/`, `event/`, `task`, `review/`, and `migration/`
  own pure validation, replay, transition, and digest policy.
- Storage `repository/` owns managed paths, durable artifact I/O, replayed
  caches, locks, snapshots, and schema migration.
- Storage assignment modules own claim eligibility and the
  lock/reload/validate/append/replay/cache-invalidate transaction order.
- Storage import modules own limits, durable jobs/control records, source
  registration and sealing, parsing, planning, building, verification,
  no-replace publication, and startup recovery.
- Transport DTOs must not become storage policy.
- API handlers own authentication, authorization, CSRF/CORS, untrusted-input
  conversion, orchestration, response mapping, and public error safety.
- In the web client, one work coordinator per tab owns leases and commands.
  Editors change drafts. Account-scoped reads are dropped on a session change.
- Browser drafts and caches are recoverable conveniences, never authoritative
  workflow state.

Read `docs/architecture.md`,
`docs/workflow-policy.md`, `docs/import.md`,
`docs/persistence.md`, and `docs/ui-ownership.md` before moving behavior across
these boundaries.

## Current-State Guardrails

Do not accidentally turn target or scaffolded behavior into a current-support
claim:

- The web client has no offline annotation or conflict-resolution workflow.
- Independent multi-annotator labeling and agreement are not operational.
- Approval review requires one reviewer and directly completes the task.
- Prelabels support the static Ultralytics YOLO ONNX contract in
  `docs/prelabels.md`. Keep browser-reported predictions distinct from server
  execution evidence.
- Review supports buttons and configurable shortcuts, not swipe decisions.
- Stylus input has emulated coverage only. No physical device or screen reader
  has a verified support claim.
- Dataset configuration and keybindings are TOML. Do not rename them to the
  target design's JSON filenames without a complete compatibility migration.
- New datasets use v3. V2 goes through the resumable v3 migration. V4
  requires the operator upgrade and separate writer admission. V1 is rejected.
- Snapshots omit images, authentication state, user keybindings, and private
  import/export control state and have no native restore operation.
- Import supports only the four documented explicit ground-truth profiles and
  creates a new dataset. It does not merge, import predictions/prelabels,
  import segmentation, or fetch remote/archive sources. Detection and pose
  export supports the explicit content round trips in `docs/export.md`; native
  identities and workflow history are not restored.
- One server process per datasets root is required. Locks and caches are
  process-local.

Update `README.md#current-limitations` when one of these boundaries changes.
Update related issues and project metadata within the authorized workflow;
otherwise report the follow-up needed.

## Persistence And Workflow Invariants

- Per-image `events.jsonl` is the authoritative append-only audit and workflow
  history. `state.json` is a derived cache and must remain replayable from the
  event log at every event boundary.
- Event mutations acquire the per-image process-local lock, reload exact state,
  validate and simulate the whole batch, commit the appended event sequence,
  replay/update state, then invalidate derived caches.
- `labello.dataset.toml`, `images-index.json`, image bytes, event logs, auth
  state, import provenance, and migration journals have distinct authority.
  Follow `docs/persistence.md`; do not guess from filenames or timestamps.
- The current version-2-to-version-3 artifact migration is durable and
  resumable. Persistence changes must cover versioned wire decoding, historical
  replay, config/index/schema/keybindings/state/events, snapshots, offline wire
  data, and interrupted publication.
- Image identity is bound to the BLAKE3 hash, not a filename. Preserve stable
  image IDs and known/duplicate paths across ingestion reconciliation.
- Validate IDs, normalized geometry, relative paths, sizes, counts, and all
  external input at their trust boundaries.
- Preserve dataset-role checks, exact assignment ownership, bootstrap-admin
  restrictions, and separate annotator/reviewer permissions.
- Import builds and verifies a complete dataset before atomic no-replace
  publication. It never partially merges into an existing dataset.
- Imported annotations and migration changes must remain reconstructable from
  events with their provenance and coverage semantics intact.
- API contract changes normally require coordinated updates to the contract,
  `labello-api`, the web client and focused tests.

## Working Approach

- Carry authorized work through to the requested endpoint. Resolve routine,
  reversible implementation choices from the issue, code, and session context.
  Ask only when missing information materially changes scope or correctness,
  or an action needs authorization not already given.
- Explicit user instructions take precedence over repository and skill
  guidelines. If an instruction requires a pause, name its file and quote the
  applicable rule; distinguish that rule from your interpretation.
- For multi-item requests, including issue-free batches, use
  [labello-orchestrate](.agents/skills/labello-orchestrate/SKILL.md).
  The coordinator owns dependency order, integration and consolidated updates.
- Before orchestrating multiple issues, delegating implementation tracks, or
  testing stacked PRs together, read
  [`docs/parallel-development.md`](docs/parallel-development.md). It owns track
  allocation, worktree isolation, branch dependencies, and group verification.
- Inspect the complete flow and its callers before editing; fix the root cause
  at the narrowest shared owner.
- Search with `rg`/`rg --files` and reuse existing patterns before adding an
  abstraction, dependency, facade, or framework.
- Check `git status` and the relevant diff before editing. Preserve unrelated
  worktree changes and never revert files you did not change.
- Add or update the smallest test that would fail if non-trivial behavior
  regressed.
- Treat import, auth, schema, event, and migration changes as high-risk even
  when their code diff is small.
- Follow existing Rust formatting and naming. Comment only behavior whose
  reason is not evident from the code.

## Safety

- Follow all redaction requirements in `docs/operations.md`.
- Logs must not include cookies, authorization headers, OAuth codes/state,
  CSRF or idempotency values, raw URLs/query strings, request/response bodies,
  image bytes, annotation geometry, review comments, uploaded filenames, or
  import source paths/content.
- Use matched route templates, safe IDs, aggregate counts, bounded categories,
  and request IDs in diagnostics.
- Never put credentials in URLs, tests, fixtures, logs, examples, screenshots,
  command arguments, or tracked configuration.
- Preserve OAuth state/flow-cookie validation, HttpOnly session cookies, exact
  credentialed CORS origins, CSRF enforcement, and dataset authorization.
- Keep `localhost` and `127.0.0.1` consistent through cookie-based OAuth flows.
- Local administrator login is loopback-only development behavior and must
  never be recommended for an internet-facing deployment.
- Live tests and manual sessions claim assignments and mutate datasets. Use
  disposable development data.

Builds and tests may generate their normal outputs and use disposable local
runtime data. Keep these paths out of commits and avoid hand-editing them unless
the task explicitly requires it. Preserve existing user data and configuration:

- `target/`
- `apps/labello-web/node_modules/`, `build/`, `.svelte-kit/`, `test-results/`
  and `playwright-report/`
- `datasets/` and all managed `.labello-server/` or `.labello/` contents
- `datasets/.labello-server/auth.json`
- `labello.server.toml`

Modify `Cargo.lock` and `apps/labello-web/package-lock.json` only when their
dependency graphs change.

## Commands

Run the canonical changed-path verification from the repository root:

```sh
./scripts/verify.sh changed origin/main
```

This fails closed on unclassified paths and selects the documentation, Rust and web
client checks for the change. Use `./scripts/verify.sh all` to run everything,
`./scripts/verify.sh docs` for a proven documentation-only change, and
`./scripts/verify.sh classify origin/main` to inspect selected risk profiles.
`docs/verification.md` owns the exact commands, prerequisites and manual checks.

Prefer focused checks while developing:

```sh
cargo test --locked -p labello-domain
cargo test --locked -p labello-storage
cargo test --locked -p labello-api
```

Run the server from the repository root:

```sh
cargo run --locked -p labello-server
```

The server creates local configuration when needed, exposes `GET /health`, and
does not serve the web client.

Install the web client with `npm ci` and run it from `apps/labello-web`:

```sh
npm run dev
```

Its [README](apps/labello-web/README.md) documents the remaining commands, scenarios
and live tests.

## Verification

- Before handing off a change, run the canonical changed-path command above.
  Use the appropriate comparison base for a stacked PR and record its SHA.
  For follow-up commits with a clean canonical receipt, follow
  [rechecking a correction](docs/verification.md#rechecking-a-correction).
  Read `docs/verification.md` for every selected risk profile and complete its
  additional manual checks. A stale lockfile, unavailable required check, or
  unclassified path is not a pass.
- Run focused checks while developing and complete required checks on the final
  change. After they pass, repeat or broaden checks only for changed code,
  failures, or unresolved concerns. Read-only analysis does not require builds.
- Web changes follow `docs/ui-design-guidelines.md` for the viewport, zoom, keyboard
  and accessibility matrix. Check the production route in Chromium. Emulation proves
  neither physical devices nor spoken output.
- For web-only changes, the local `changed` command runs the static, unit and bundle
  checks. Hosted exact-head `Testing` runs the broad browser suites. Add focused
  journeys and a production-route regression with `./scripts/verify.sh browser`.
  Run one local browser suite at a time. Follow
  [local browser runs](docs/verification.md#local-browser-runs) and the group
  freeze in `docs/parallel-development.md`.
- Documentation-only changes require content review, local-link/anchor checks,
  `git diff --check`, and focused diff inspection. They do not require the Rust
  baseline unless they exercise generated contracts or examples.
- Record acceptance evidence, exact commands and results, omitted checks,
  residual risks, and preservation of unrelated changes in the PR template.

## Completion And Review

Follow the [workflow scope](docs/verification.md#workflow-scope) for the user's
requested endpoint. A request to package changes as a PR ends with a verified
remote draft marked **Awaiting CI**. End-to-end issue implementation also owns
CI failure fixes and the CI-gated **Ready for review** handoff. A standalone PR
without an issue does not require creating one.

Only report **Ready for review** after the required `Testing` check succeeds on
the PR's exact current head SHA and the authorized handoff is complete. Follow
`docs/verification.md` for assignments and project transitions. Preserve
existing reviewer requests; agents do not add or remove requested reviewers.

For authorized acceptance, start independent review while CI runs. Follow the
[review gates](docs/verification.md#artifact-safety-and-review-gates) for
provisional verdicts and re-checks after revisions.
Independent acceptance belongs to a human or separately instructed verification
agent who audits the original requirements, final diff, and evidence. The
implementer cannot provide that decision. Merging, closing issues, and marking
work accepted require both the CI and independent-review gates plus user
authorization for those actions.

## Updating a checkout

- Fetch the intended upstream and inspect divergence and local changes first.
  Fast-forward a clean branch when possible. For an authorized update of a
  diverged branch with only unpublished local commits, prefer rebasing those
  commits onto the fetched tip. Preserve local changes and merge topology.
  Never rewrite published history without explicit authorization.
- Use temporary integration branches for test merges. Prefer squash merges
  for authorized PR merges when supported and consistent with the target.
- Restart uses the existing build. For an update and rebuild, update the
  intended checkout first, use its configured development build and restart
  procedure, then check API health, the frontend and the running source SHA
  against the intended revision when the build exposes it.

## Commits

- Commit when requested directly or as a necessary part of an authorized PR
  publication or end-to-end issue implementation. Those requests authorize
  task-scoped commits, pushes, and draft PR publication after verification.
  Ordinary edits and analysis do not authorize commits.
- Stage only task-related files.
- Never commit secrets, runtime data, generated distributions, or unrelated
  worktree changes.
