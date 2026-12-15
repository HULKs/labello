# Verification and acceptance

This contract separates implementation evidence, mechanically enforced checks,
and independent acceptance. Passing commands is necessary evidence; it does not
replace review of the intended behavior, production path, or risks.

## Canonical entry point

From the repository root, verify a branch and any local changes against its
comparison base with:

```sh
./scripts/verify.sh changed origin/main
```

Hosted CI calls the `audit` and `plan` stages of
`./scripts/verify.sh ci <pull-request-base-sha>` before it starts parallel jobs.
All plans classify every changed path and reject unclassified paths.
The `main` ruleset requires the Rust jobs and all ten web jobs by name.
For every PR targeting `main`, the plan selects both suites. Reproduce the
selection with `GITHUB_BASE_REF=main ./scripts/verify.sh ci <base> plan`.
The wiki workflow checks documentation on every PR.

Other targets and local checks use the changed paths to select suites.
Calling `ci` without a stage runs the path-selected checks sequentially.
Documentation-only changes run the documentation profile. Changes confined
to documentation and the web client in `apps/labello-web` run the audit and
the [web client checks](#web-client) without the Rust baseline. For those changes
the local `changed` command stops before the broad browser suites and leaves
them to the hosted `Testing` job on the exact head; see
[local browser runs](#local-browser-runs). Classification
includes deletions and both paths of Git-detected renames and copies in the
branch, index, and working tree. Changes to the contract crate or generated
OpenAPI document select both. Every other change runs the Rust baseline, and
infrastructure changes also run the web client checks. Use `./scripts/verify.sh all`
to run everything, or `./scripts/verify.sh classify <base>` to inspect the
selected profiles. `./scripts/verify.sh plan <base>` prints the local checks
that `changed` would select.

The required baseline is:

```text
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets --all-features -- -D warnings
cargo test --locked --workspace --all-features
```

CI preserves those test selections with pinned cargo-nextest 0.9.143 and a
separate doctest job:

```text
cargo nextest run --locked --workspace --all-features
cargo test --locked --workspace --all-features --doc
```

The final Cargo command is intentionally retained because Nextest does not run
doctests on stable Rust. The local `changed`, `baseline`, and `all` commands use
ordinary `cargo test`, so contributors do not need cargo-nextest. The `ci`
command requires it and fails if the pinned prebuilt tool was not installed.

Every Cargo command that resolves dependencies uses locked mode, and the web client
installs with `npm ci`. A stale tracked lockfile is a failure and is never rewritten
by verification.

Prerequisites are Python 3.10 or newer, Rust 1.98.0 with rustfmt and Clippy, and the
Node.js version in `apps/labello-web/.nvmrc`. CI declares the prerequisites per job in
`.github/workflows/ci.yml` and calls this script rather than duplicating commands. The
final `Testing` job fails closed unless the plan and every selected parallel job
succeeded, while requiring an unselected conditional job to be skipped. The script's
audit checks those links, the PR evidence sections, shell syntax, diff whitespace, and
complete classification of tracked paths.

## Rechecking a correction

Start with a clean, committed revision and run the canonical command against
the fetched PR target. A successful clean run records a private receipt in
the worktree's Git directory. A new clean `changed` run invalidates that
head's prior receipt before checking the base, even for revision expressions
that cannot create a replacement receipt. To check a follow-up commit in the same
worktree, pass the **full SHA of that canonical head** as the argument.

```sh
./scripts/verify.sh delta <canonical-head-sha>
```

The comparison covers every change since the canonical run, including earlier
corrections. Never chain delta receipts. Fetch and check the target again
before handoff. The local command cannot see remote movement, and a pinned
base SHA stays fixed even after a fetch. Rerun `changed` against the new
target if it moved, the earlier head is no longer an ancestor, the receipt
is missing or stale, or the change cannot be classified safely. Finish any
dirty work before relying on a receipt. Resolve unclassified paths first.

| Correction since the canonical head | Local verification |
|---|---|
| Eligible Markdown only | Documentation checks and manual content review |
| Direct scenario or live spec edits | Audit, clean npm install, type and lint checks, Chromium setup and the affected specs under the browser lock |
| Application, shared fixture, configuration or infrastructure changes | Canonical checks against the original base and the applicable focused journeys |

The Markdown shortcut covers `README.md`, `CONTRIBUTING.md` and Markdown
under `docs/`. Those edits can accompany specs directly in
`apps/labello-web/e2e/` (`*.e2e.ts`) and `e2e/live/` (`*.live.ts`).
The live command builds the server and operator tools. Use a full run
for deletions, renames, detected copies or file type changes. Delta checks
require regular files in both Git and the checkout, excluding symlinks and
submodule entries.
The shortcut covers local automation only. Keep the manual profile checks,
production regressions, updated visual evidence, exact-head hosted `Testing`
and independent reassessment of the complete change. Record the canonical
head, the follow-up head, the selected checks and any evidence carried over.

## Rust compatibility contract

`rust-toolchain.toml` selects the exact 1.98.0 compiler for local commands, CI and the
release image. Run `rustup show` to install it. Every maintained package declares that
MSRV. An increase is a coordinated change to the toolchain pin, manifests, CI, release
image and current documentation. Dependency updates must pass on 1.98.0 with the tracked
lockfile. The external release image must be verified before rollout as described in
[deployment](deployment.md).

## Risk profiles

The script selects profiles conservatively from changed paths. The machine
baseline is shared; the following checks are additional acceptance evidence.
If a change crosses profiles, apply all of them.

### Web client

The `web` profile covers `apps/labello-web`, the generated contract and recorded
fixtures in `crates/labello-contract` that it consumes, and all
infrastructure paths. Node.js comes from `apps/labello-web/.nvmrc`; npm is the
pinned `packageManager` in `package.json`, and `package-lock.json` is the only
lockfile. The complete local stage runs, from the repository root and then from
`apps/labello-web`:

```text
cargo build --locked -p labello-server
cargo build --locked -p labello-storage --bins
npm ci
npm run check
npm run lint
npx playwright install chromium
npm run test:unit
npm run build
npm run check:bundle
npm run test:e2e
npm run test:e2e:live
```

`npm ci` installs exactly the committed lockfile and fails when it is stale.
`check` is strict TypeScript and Svelte checking, and `lint` is Prettier and
ESLint. `test:unit` runs Vitest twice: node tests for the generated-operation
adapter, fixture decoding and the work coordinator against the named MSW
scenarios, and component tests in headless Chromium that assert roles, names,
descriptions and keyboard behavior. `check:bundle` fails when the static build
lacks its HTML entry or contains development scenario code. `test:e2e` drives
the named scenarios on the Vite dev server. `test:e2e:live` builds the release
bundle, serves it with `vite preview` on one origin with `/api` proxied, and runs
the journeys against a disposable `labello-server` on a temporary datasets root
with loopback development login. Set `LABELLO_SERVER_BIN` to test another
server build and `LABELLO_E2E_KEEP_ROOT=1` to keep the temporary root and its
server log for diagnosis. The Playwright browser download needs network access
on the first run.

#### Hosted web checks

The plan checks out the pull request merge commit with both parents and
compares it to its first parent, the target revision used for that merge.
The event payload can name an older base after the target branch advances.
Planning fails if either parent is unavailable. If the plan selects `web`, the required
`Testing` job waits for all ten matrix jobs. A failed shard fails the matrix
and leaves the other jobs running. Each runner checks out the same revision,
runs `npm ci` and installs Chromium when needed. Reproduce one job with
`./scripts/verify.sh ci <base> <stage>`.

| Stage | Checks |
| --- | --- |
| `web-lint` | Prettier and ESLint |
| `web-checks` | Svelte and TypeScript checks, both Vitest projects, static build and bundle inspection |
| `web-scenarios-1` through `web-scenarios-5` | Playwright scenario shards with `--fully-parallel`. Each test has its own browser context. Explicit serial groups stay together. |
| `web-live-1` through `web-live-3` | Playwright file groups, one worker per runner, each with a fresh preview build, server and disposable data root |

Live jobs overlap npm and Chromium installation with native builds. Each
builds the pinned historical server and replay reader first, saves them
outside the Cargo target, then builds the candidate server and storage
binaries together with `cargo build --locked --target-dir target/web-live -p labello-server -p labello-storage --bins`.
Both builds use the dev profile with debug assertions, no debug symbols and
no incremental compilation. The script cleans workspace packages before
switching revisions so only third-party dependencies can be reused. Only
`web-live-3` saves the shared Rust dependency cache. A cache miss builds
from source. No job consumes another runner's executables or test data.

To check a shard split, compare the sorted output of Playwright `--list`
for the full suite with the combined test entries from every shard. Include
the stage's parallelism flags and retain duplicates in the comparison.
Measure hosted wall time through the last required job, including setup
and cache saves, and report total runner time separately.

#### Local browser runs

Locally, `./scripts/verify.sh changed`
runs the complete stage only when the change also needs the Rust baseline,
such as a contract, API or infrastructure change. A change confined to the web
client and documentation runs every command up to `npm run check:bundle` and
then stops. The scenario suite and the live journeys take a long time and load
a shared development host heavily, and hosted CI already runs them on the head
that gates the PR. For such a change, record locally:

- the static, unit and bundle checks from `changed`;
- the focused scenarios or live journeys that cover the change, with
  `./scripts/verify.sh browser scenarios <spec-or-grep>` or
  `./scripts/verify.sh browser live <spec-or-grep>`. The arguments go to
  Playwright, so `-g <title>` and file filters work;
- a regression check on the production route that fails before the fix, such
  as a live journey against the built bundle, when the change touches loading,
  first paint, focus, session or draft behavior; and
- the exact-head hosted `Testing` result once it exists. A local pass never
  substitutes for it.

Run `./scripts/verify.sh web` for the complete stage locally when hosted CI
cannot cover the revision. That applies to an untested combination of
interacting tracks (see [parallel development](parallel-development.md)) and
to diagnosing a hosted browser failure.

Every local browser suite, including Vitest's component tests, runs under one
lock in the clone's shared Git directory, so runs from different worktrees
queue instead of contending for CPU. Run one browser suite at a time on a
shared host, and don't start one beside a heavy Cargo build that you control.
Measure wall time and host load from complete runs before raising Playwright
workers or sharding a suite. CI runs these stages without that contention. Vite refuses a second
`vite preview` of the same checkout. Run the live journeys from a worktree
that is not serving a preview, such as a local development instance.

Scenario names and their fixtures are listed in
[`apps/labello-web/README.md`](../apps/labello-web/README.md). Read
[UI design](ui-design-guidelines.md) and [UI implementation](ui-ownership.md) before
changing the client. Visual changes need the screenshots described in
[visual evidence](#visual-evidence-in-pull-requests) and the viewport, zoom and keyboard
[matrix](ui-design-guidelines.md#verification).

Pen and touch changes also run the Chromium, Firefox and WebKit
[qualification journeys](archive/plans/frontend-rewrite/ledger/accessibility.md#running-the-journeys).
They do not replace the [physical iPad procedure](stylus-input.md#physical-ipad-procedure).

### Domain, events, and schema

Read [`architecture.md`](architecture.md), [`persistence.md`](persistence.md),
and any affected import or UI ownership contract. Cover validation and invalid
transitions, replay at every event boundary, current and supported legacy wire
decoding, schema compatibility, digest or provenance behavior, and negative
geometry/identifier bounds. A persisted-shape change also requires interrupted
migration and historical replay evidence across every affected artifact.

### Storage, migration, ingestion, and import

Read [`persistence.md`](persistence.md), [`import.md`](import.md), and
[`operations.md`](operations.md). Test the complete lock/reload/validate/
append/replay/cache-invalidate transaction, atomic publication, no-replace and
rollback behavior, cache rebuilding, restart and interruption recovery, limits,
duplicate and invalid input, and concurrent or stale-assignment races relevant
to the change. Import changes must cover parse, plan, build, verification,
publication, durable job recovery, provenance, and bounded-resource failures.

### API and security boundaries

Read [`api.md`](api.md), [`configuration.md`](configuration.md), and
[`operations.md`](operations.md). Cover route and role matrices, exact
assignment ownership, authentication, OAuth state and flow cookies, CSRF,
credentialed CORS, request limits, untrusted-input conversion, safe public
errors, and failure responses. Inspect logs for the redaction contract: no
credentials, raw URLs or bodies, filenames or source paths, image content,
annotation geometry, review comments, or idempotency values. Test denied and
cross-dataset cases, not only the authorized path.

### Documentation only

Run `./scripts/verify.sh docs`. Review the changed content against current code
and tests, check every changed local link and anchor, run `git diff --check`, and
inspect the focused diff. Check affected behavior against its complete flow.
Documentation-only changes do not require the Rust baseline unless they exercise
generated contracts or examples. Run `python3 scripts/docs.py check` for local
links, anchors, metadata, and wiki publication coverage.

Infrastructure changes never receive the documentation-only optimization. They
run the Rust baseline and the web client checks. An unknown path has no profile: if the classifier cannot
prove a surface irrelevant, verification fails instead of skipping it.

Release workflow, deploy workflow, `deployment/`, and `tools/` changes use the
infrastructure profile. The baseline runs the Rust deployment transaction
tests. The audit also rejects SSH, sudo, package installation, and Python in
the deploy workflow and requires its pinned GitHub CLI checksum, local
`verify-release`/`receive`/`status` boundary, immutable-release check,
attestation signer, and flushed barrier documentation. Real guest systemd,
mount, Caddy, TLS, and GitHub environment tests remain manual rollout evidence.

## Workflow scope

The requested task determines which lifecycle stages the agent owns. These
boundaries do not waive verification or independent acceptance:

| Request | Endpoint and owner |
| --- | --- |
| Analyze or independently verify | Reconstruct the issue, PR or package contract and report findings and an evidence-backed verdict. |
| Package existing changes | Verify the exact scope and publish the draft. Report implementation failures to the owner. |
| Implement and publish | Own scoped fixes through the requested endpoint. A request to open a PR ends at **Awaiting CI**. |
| Publish a roadmap package | Use the orchestrator's brief and the package decisions, target the integration branch and follow the brief on the CI wait and draft or ready state. |
| Implement an existing issue end to end | Implement, publish, fix CI failures and hand the green PR to independent review. |
| Guide changes through merge | Coordinate independent review alongside CI, fix blockers, verify all gates and merge only authorized revisions in dependency order. |
| Ready an existing draft | Verify exact-head Testing, complete authorized metadata updates and read back the handoff. |

Use [issue implementation](../.agents/skills/labello-implement-issue/SKILL.md)
for filed issues and [PR publication](../.agents/skills/labello-publish-pr/SKILL.md)
for the scope, verification, publication and CI loop. Use
[independent verification](../.agents/skills/labello-verify-change/SKILL.md)
for a separate acceptance decision. In unattended work, report a blocker or
inseparable scope in the final result.

For an issue-free PR, use the user or orchestrator brief as the acceptance
contract. Update status, iteration and assignments only for an existing linked
issue or project item when the request authorizes it. Merge, issue closure
and acceptance require user authorization and the gates below.

Before coordinating multiple issues or testing dependent PRs together, follow
[parallel development](parallel-development.md) for worktree ownership and
verification of the combined group. Each PR still needs its own required CI.

## Evidence and independent acceptance

The pull-request template is the required proof bundle. It records:

- changed behavior or contract and the complete production ownership path;
- every acceptance criterion mapped to concrete evidence;
- regression protection and why it would fail before the fix;
- exact commands, outcomes, environment, and material limitations;
- required visual/browser states and artifacts;
- normative documentation reviewed or updated;
- unresolved risks and checks not performed; and
- preservation of unrelated worktree changes.

### Local evidence record

After verification on a clean commit, prepare a draft in the same worktree:

```sh
./scripts/verify.sh evidence collect
# Edit the printed evidence.json file, then check it and preview the PR body.
./scripts/verify.sh evidence validate
./scripts/verify.sh evidence render
```

These commands also work as `python3 scripts/pr-evidence.py` followed by
the same subcommand. The worktree's Git directory holds
`labello-evidence/<head>/verification.json` and the separate `evidence.json`.
Keep the generated fields intact. Fill in the behavior, ownership, regression,
environment, browser checks, documentation, risks and limitations. Use one
acceptance row per criterion. Record additional commands and outcomes in
`checks`, and carry findings and their resolution evidence in `reviewFindings`.
Use short, redacted summaries. Never paste logs, credentials or user data.

For a nonvisual change start `visual` with `Not applicable` and explain why.
Otherwise describe the comparison, place reviewed captures in the sibling
`visual/` directory and add a `visualEvidence` row per file. Supply a basename,
full revision, direct HTTPS link and caption covering state, browser,
viewport, DPR and zoom. Include the current head. To import a completed
copy of the draft and compute omitted SHA-256 hashes, run
`./scripts/verify.sh evidence collect --input <file>`. Follow the
[publication rules](#visual-evidence-in-pull-requests) before sharing.

Report CI and independent review separately. Leave pending results pending.
For final results record the check link and independent source against the
reviewed head. Validation checks local consistency using trusted checkout
and Git metadata. It cannot verify a remote claim, redact free text, publish
a PR or grant acceptance. Inspect the rendered Markdown and confirm each
checklist item yourself against the hosted revision and review decision.

### Visual evidence in pull requests

Every pull request with any visual change must include screenshots or recordings
in its `Visual or browser evidence` section when the draft is opened. This
includes changes to layout, styling, text, icons, and visible interaction states,
regardless of which files implement them. Apply this requirement when updating
an existing draft too.

Capture the affected states from the verified implementation. Show before and
after for existing views where a comparison is available; for a new view, show
the resulting view. Explain any unavailable before capture. Use a recording
when motion or an interaction sequence cannot be demonstrated by still images.
Caption each artifact with the change it demonstrates, state or scenario,
viewport, DPR/zoom, tested revision and browser. Record any uncommitted diff at capture time
and its resulting published commit. Refresh evidence when later edits change
the depicted result.

Embed the captures or link directly to hosted artifacts that PR reviewers can
open. Local filesystem paths, inspection claims, test output, and accessibility
trees alone do not satisfy this requirement. Read back the published PR and
check that its evidence links resolve to the intended captures. If safe capture
or reviewer-accessible hosting is unavailable, report the blocker and leave
publication incomplete. Use `Not applicable` only when there is no visual change,
with a brief explanation; browser checks may still apply.

For Inspect, Annotate and Review, use the [synthetic capture commands](../apps/labello-web/README.md#visual-evidence)
when their scenarios cover the change. The local gallery pairs the same
state on two revisions. Check the visible differences and review the media
before publishing. Capture additional states separately. Scenario recordings
cannot establish production behavior, actual browser zoom or device support.

Use the inspection procedures and coverage limits in the UI and browser risk
profiles above. Prepare captures using disposable, non-sensitive content and
apply the artifact redaction requirements below before uploading. Keep evidence
outside tracked and runtime dataset paths.

### Artifact safety and review gates

Artifacts and logs must follow [`operations.md`](operations.md): never upload
secrets, credentials, runtime datasets, raw request data, image bytes,
annotation geometry, review comments, uploaded filenames, or import paths.

After assembling the proof bundle and publishing a draft, the contributor
leaves the change **Awaiting CI**. The required check must succeed for the pull request's exact
current head SHA; a local run or success on an earlier head is not a substitute.
A failed check returns the change to implementation, while a pending, missing,
cancelled, or inaccessible check is recorded as not verified.

Within an authorized review handoff, only after exact-head CI success may the
change become **Ready for review**.
For authorized assignment updates involving an existing linked issue or
project item, assign the PR and linked issue, if present, to the PR author.
Move applicable existing items to `In review` when authorized. Preserve all
requested reviewers. An integration PR may stay draft after green CI when
the package brief calls for it.

When independent acceptance is in scope, start the review as soon as the draft
and evidence are available. CI and review can proceed concurrently. This
does not change the draft state or request GitHub reviewers. An independent
human or separately instructed verification agent reconstructs the contract
from the issue, PR brief or roadmap package, audits the final diff and proof
bundle, and tries to falsify each claim. The reviewer
may cite the exact-head hosted `Testing` run as evidence for the broad suites
instead of rerunning them. Review time goes to the source and production-route
checks those suites miss: focused regressions that distinguish base from head,
stale responses, account switches, draft recovery and first-frame behavior. High-risk review follows
the complete applicable transaction, failure, recovery, authorization,
compatibility, and redaction boundaries. Only after that review and all required
checks pass may an issue be accepted or closed.

### Combining review and CI

Record the reviewer, PR, base and head SHAs, acceptance matrix, findings,
limitations and any checks still needed. Return blocking findings immediately.
A successful independent review with only hosted checks pending may report
**REVIEW PASSED — CI PENDING**. It cannot authorize readiness or merge.

The reviewer may explicitly make acceptance conditional on successful
`Testing` covering the recorded revision. The coordinator can record that
decision as **VERIFIED** only after reading back the same base and head,
successful `Testing`, all other required checks and the absence of unresolved
blockers. If review work remains, a required check failed, either revision
changed or the reviewer gave no such decision, obtain an independent
re-check. The implementer cannot supply the verdict.

On revision, carry forward the findings and their reproduction steps.
Inspect the full new merge-base diff and the changes since the last reviewed
head. Re-test fixes and adjacent failure paths. Reuse earlier observations
only where the relevant implementation, inputs and assumptions still match.
Record their source revision and why they apply. A changed base or head
requires reassessment and applicable verification, including current CI.
A new reviewer can resume from this record.

For stateful changes, try transitions as well as isolated failures. Examples
include success followed by an outage and recovery, denial followed by a
failed retry, and delayed responses after navigation or a change of account.
Check both the permitted recovery and what must remain inaccessible.

### CI failures

Match a failure notification to the active head and inspect the failing job.
Distinguish a worker failure from its aggregate `Testing` result. Reproduce
the failing case with the smallest relevant command, fix the cause and
verify the affected suite. Retry a transient runner or service failure with
the reason and prior result recorded. A retry alone cannot resolve an
unexplained product failure. Track unrelated intermittent failures separately
with a reproducer when possible. Keep required checks and assertions intact.

## Repository enforcement

The `CI` pull-request workflow exposes descriptive parallel jobs behind the
required `Testing` status check. The active `main` ruleset also requires
`Plan verification`, the four Rust checks, the ten web checks and
`Check documentation`. Coordinate any job renames with the ruleset.
The workflow has read-only repository permissions and uploads no artifacts.
Repository administrators must configure a branch protection rule or ruleset
for `main` that:

- requires pull requests and at least one approving independent review;
- requires `Testing` to pass on the current head;
- blocks direct pushes and force pushes, including administrator bypass unless
  an audited emergency procedure explicitly applies; and
- requires conversations to be resolved before merge.

The workflow file cannot activate repository-hosted branch protection by
itself. The rule must be enabled in GitHub before this contract is considered
fully enforced; record that repository-setting check in rollout evidence.

## Export round-trip verification

Export changes require storage capture, source mutation, cancellation,
publication failure, retention/restart, and archive integrity checks. API
checks exercise unauthenticated, non-admin, CSRF, revoked-role, safe-error,
rejection of the retired HEAD operation, and streamed GET paths. UI checks additionally exercise real browser
preflight, start, download, reload/history, cancellation and retry, including
the documented viewport and keyboard matrix.

Generate both profiles through the production export service, extract them,
and reimport through the production browser-folder protocol:

```sh
mkdir -p .worktrees/export-reader-artifacts
LABELLO_EXPORT_ROUND_TRIP_ARTIFACTS="$PWD/.worktrees/export-reader-artifacts" \
  cargo test --locked -p labello-storage export::round_trip
```

Use a new artifact directory for each run; the test refuses to overwrite
profile directories. It checks hashes, distinct classes with equal names,
object counts, normalized geometry at `1e-6`, Visible/Occluded/Not present
states, keypoint names, empty coverage and train/val/test preservation. It
also asserts the documented loss of native identity/history and materialized
pose boxes. These fixtures are synthetic and contain no user data.

The reader check uses CPython 3.12, a private virtual environment, pinned
Ultralytics 8.4.125 and CPU Torch 2.8.0/Torchvision 0.23.0. Dependency setup
requires network access; the actual reader script refuses socket connections,
uses a local repository font, constructs no model, and checks that production
artifacts remain unchanged. Install into the private environment only:

```sh
python3.12 -m venv .worktrees/export-reader-venv
.worktrees/export-reader-venv/bin/python -m pip install \
  --index-url https://download.pytorch.org/whl/cpu \
  torch==2.8.0+cpu torchvision==0.23.0+cpu
.worktrees/export-reader-venv/bin/python -m pip install \
  -r crates/labello-storage/tests/export-reader-requirements.txt
.worktrees/export-reader-venv/bin/python \
  crates/labello-storage/tests/export_reader.py \
  .worktrees/export-reader-artifacts \
  --report .worktrees/export-reader-report.json
```

The dataset reader must report both production profiles, preserved image and
object counts, zero network attempts, zero constructed models, and unchanged
input artifacts. Empty-only validation/test fixtures can produce the reader's
expected training warnings. This command validates dataset reading, not
training or prediction. Keep the dependency freeze, exact interpreter and
reader versions, command logs, archive hashes, and JSON report with acceptance
evidence. The reader check supplements canonical verification; it does not
replace it.

## Scheduling sensitivity

Run `python3 scripts/simulate-pass-scheduling.py` for paired synthetic
workloads with one or four annotators, one or three reviewers, sparse and
dense images, 1, 2 or 5
prepared assignments and dwell values of 4, 8, 16 or 32. The two response
policies accept or decline every voluntary suggestion. Exhaustion can always
switch. Each row reports images finished at a fixed horizon, class and pass
changes, responses and displaced reservations. Compare pairs with the same
inputs. The model assumes fixed switching costs, serial work within a task
and no self-review exception. It is a sensitivity check. Use the storage
transaction tests and a disposable replay to verify actual serving.

## Concurrent polling performance

The opt-in Linux test `tests::polling_performance::nine_client_polling_performance`
uses the production Axum router with authenticated sessions, authorization, CSRF,
real storage transactions, and disposable synthetic metadata. It does not contact
production or use real user data. It creates 6,928 images with eight annotations
and eight versions per annotation, then warms statistics and presence. Nine
concurrent clients each open a workspace and perform five cycles. Each cycle
acquires and displays an Objects item, confirms it, then reads queue choices,
the statistics summary and presence. The claim timing includes reuse if the preceding confirm
already reserved the next item. This is an accelerated contention workload.
Timing covers the router through JSON decoding and excludes HTTP transport,
image delivery, browser rendering, TLS and proxy latency. Storage workflow
regressions separately bound image-state and event-log
reads during warm item claims, display and submission in both annotation and review,
including claims after a prefix of finished images, and
check retained and unseen reservation release on departure.

```sh
cargo test --locked --release -p labello-api nine_client_polling_performance -- --ignored --nocapture
```

`LABELLO_BENCH_IMAGES` and `LABELLO_BENCH_ROUNDS` override the default image and
cycle counts. Provide at least nine images per round plus nine for next-item
reservations. Output contains only aggregate
fixture size, workload counts, process CPU seconds, logical read bytes, process
peak RSS, wall time, and route mean/p95 microseconds. Peak RSS includes fixture
creation and warming. Logical reads include filesystem-cache hits and do not
measure physical disk throughput. The test requires Linux `/proc` and `getconf`.

For WP42 capacity qualification set `LABELLO_BENCH_CAPACITY=1`. The same
driver defaults to 100,000 indexed synthetic images, ten enabled workflows
and one round of nine Overview claims. The coordinator opens every workspace
before starting claim workers. A failed open terminates setup with its HTTP
status. The catalog starts with pending work and no image binaries or
annotation histories. Use separate processes to
repeat a cold repository run. Filesystem pages may stay warm. The driver
returns the first 100 filtered tiles, walks every cursor, samples pages in the
second half and probes the last cursor during claims until a write invalidates
it. After the workers finish, it reads page one again, republishes the index
and times the synchronous rebuild through delivery of the first page. The
rebuilt page must preserve the stable total and ordered first-page image IDs.
Repeat with `LABELLO_BENCH_CAPACITY=cold` for cold and warm first-page reads racing the
nine claims in a fresh process. The driver prints aggregate timings and process
counters to stdout. Provision scratch space through `TMPDIR`. To diagnose
role-queue contention, add `LABELLO_BENCH_QUEUE_TIMING=1` and run with
`LABELLO_BENCH_CLIENTS=1`, then `9`. This enables only the storage queue
timing target and repeats each queue-choice read immediately to probe reuse.

Run the candidate and baseline polling drivers with identical counts and
build profiles. Record their revisions and route differences. For the browser
measurements, run the Chromium canvas performance suite and the Inspect
capacity component test. The [WP42 measurement record](archive/plans/frontend-rewrite/capacity.md)
gives commands, equipment and the outstanding target-hardware gate.

## Whole-image progress benchmark

Run `cargo test --locked -p labello-storage --lib benchmark_progress -- --ignored --nocapture`
to measure the storage read model with 100,000 active image records and ten
enabled workflows. The synthetic images start with empty histories. The test
warms the assignment cache before issuing two overlapping Overview claims.

On the development Linux host with Rust 1.98.0, an unoptimized build scanned
the million pairs in 1.28 s. Warm sample reads averaged 1.37 µs over 10,000
reads and candidate distance averaged 1.20 µs over 100,000 lookups. A terminal
event write followed by a fresh sample took 39.9 ms. The two concurrent claims
returned in 367 ms and 797 ms, with the subsequent progress refresh taking
18.2 ms. Peak process RSS was 418 MiB including fixture construction, the image
index and both assignment and progress caches. Dense histories add replay
work. Deployment hardware and transport latency require separate measurements.

## Generated HTTP contract

From the repository root, regenerate the OpenAPI
document with the production route registrations:

```sh
cargo run --locked -p labello-api --bin generate-openapi > crates/labello-api/openapi.json
cargo test --locked -p labello-api --test openapi
```

Regenerate the TypeScript declarations with `./scripts/contract-types.sh generate`.
Run `./scripts/contract-types.sh check` to regenerate in a temporary directory,
compile with TypeScript 5.9.3 in strict mode and compare against the checked-in
declarations. Both commands require Node and npm and use openapi-typescript
7.10.1. The script installs the locked dependency tree with `npm ci` in the
temporary directory. The workspace test stage checks both generated artifacts and compares
the mounted methods and paths against OpenAPI and the legacy inventory.

The registration boundary protects against accidental undocumented operations
introduced by ordinary code outside `handlers::registration`. Changes to the
owner itself require review. Its `production_service` composes the full HTTP
service and its `serve` function attaches that service to the listener. After
Axum matches a path, the outer guard checks the template and method before
running any application middleware. It handles routing failures and registered
CORS preflights directly. Rejections use the standard request ID, envelope, and
redacted request log.

The Clippy stage runs `python3 -B scripts/check-api-ownership.py`. It checks
Rust sources for registration lint suppressions outside the owner and uses Cargo
metadata to check all direct dependencies of `labello-server`, including renamed,
optional, development, and target-specific dependencies. Axum, Tower, tower-http
and Hyper belong behind the API service entry point. The server configuration
matrix starts that entry point on a loopback listener.

The web client reads the declarations and `crates/labello-contract/fixtures`
only through `apps/labello-web/src/lib/api/contract.ts`, so a contract change
also selects the [web client](#web-client) profile.
