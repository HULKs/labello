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

CI uses the equivalent `./scripts/verify.sh ci <pull-request-base-sha>` command
contract. The hosted workflow first calls its `audit` and `plan` stages, then
runs the selected verification stages as separate parallel jobs. Calling `ci`
without a stage runs those same checks sequentially for local reproduction.
Both forms classify every changed path, and an unclassified path fails closed.
Documentation-only changes run the documentation profile. Changes confined to
documentation and the Svelte web client in `apps/labello-web` run the audit and
the [web client checks](#web-client) without the Rust baseline. Classification
includes deletions and both paths of Git-detected renames and copies in the
branch, index, and working tree. Changes to the contract crate or generated
OpenAPI document select both the Rust baseline and web checks. Every other
change runs the baseline, browser-affecting changes also run the release Trunk
build, and web-affecting changes also run the web client checks. Use
`./scripts/verify.sh all` to run the baseline, browser build and web client
checks without changed-path optimization, or `./scripts/verify.sh classify <base>`
to inspect the selected profiles.

Hosted native-build jobs refresh Ubuntu's `ubuntu.sources` package index only.
The required native libraries come from Ubuntu; third-party repositories bundled
with the runner image must not block their installation. APT signature and hash
verification remain enabled.

The required baseline is:

```text
cargo fmt --all -- --check
cargo fmt --manifest-path apps/egui-mcp-inspector/Cargo.toml --all -- --check
cargo clippy --locked --workspace --all-targets --all-features -- -D warnings
cargo clippy --locked --manifest-path apps/egui-mcp-inspector/Cargo.toml --all-targets --all-features -- -D warnings
cargo test --locked --workspace --all-features --exclude labello-ui
cargo test --locked -p labello-ui --all-features
cargo check --locked --manifest-path apps/egui-mcp-inspector/Cargo.toml
cargo test --locked --manifest-path apps/egui-mcp-inspector/Cargo.toml --all-features
cargo check --locked -p labello-wasm --target wasm32-unknown-unknown
```

The workspace and `labello-ui` tests are disjoint so CI can run them in
parallel. The dedicated UI command uses all features, which keeps
`inspector-presets` coverage explicit without executing those tests twice.
Browser, shared-rendering, browser-persistence, browser-import,
deployment-asset, and relevant shared dependency changes additionally run,
from `apps/labello-wasm`:

```text
trunk build --release --locked
```

CI preserves those test selections with pinned cargo-nextest 0.9.143 and a
separate doctest job:

```text
cargo nextest run --locked --workspace --all-features --exclude labello-ui
cargo nextest run --locked -p labello-ui --all-features
cargo test --locked --workspace --all-features --doc
```

The final Cargo command is intentionally retained because Nextest does not run
doctests on stable Rust. The local `changed`, `baseline`, and `all` commands use
ordinary `cargo test`, so contributors do not need cargo-nextest. The `ci`
command requires it and fails if the pinned prebuilt tool was not installed.

Every Cargo command that resolves dependencies and the Trunk build use locked
mode. A stale tracked lockfile is therefore a failure and is never implicitly
rewritten by verification.

Prerequisites are Python 3.10 or newer for documentation checks, Rust 1.98.0,
Cargo, `rustfmt`, Clippy, the
`wasm32-unknown-unknown` target, Trunk 0.21.14, and the native libraries required
by `eframe`. CI declares the applicable prerequisites per job in
`.github/workflows/ci.yml`, restores job-scoped dependency build artifacts for
the root or standalone-inspector target directory, downloads pinned prebuilt
Trunk and cargo-nextest binaries only where needed, and invokes this script
rather than duplicating verification commands. Job identity is part of each
cache key, preventing parallel jobs from racing to publish one immutable cache;
keys also include the Rust toolchain, Cargo manifests and lockfiles, and relevant
compiler environment. Caches therefore work across compatible hosted runners
without relying on machine reuse. The final `Testing` job fails closed unless
the plan and every selected parallel job succeeded, while requiring an
unselected conditional job to be skipped. The script's audit checks those
links, the PR evidence sections, shell syntax, diff whitespace, and complete
classification of tracked paths.

## Rust compatibility contract

`rust-toolchain.toml` is the compiler source for local commands and CI bootstrap.
The root workspace and standalone inspector workspace both require Rust 1.98.
Every maintained package inherits that MSRV. Commands from either directory
resolve to the exact 1.98.0 compiler, including rustfmt, Clippy, and the WASM
target. Install the pinned prerequisites with:

```sh
rustup show
```

Rustup reads the repository toolchain file and installs the declared compiler,
components, and target. Cargo manifests declare the MSRV for both workspaces.
CI uses that toolchain to build and test the supported matrix below. Release
images include the same compiler and build prerequisites. Keep these settings
aligned when changing the baseline; there is no custom toolchain-policy audit.

| Workspace or target | Required locked compatibility evidence |
| --- | --- |
| Root, native host | All maintained members including server and deployment tool; all targets/features in Clippy and all features in tests, with separate UI and doctest coverage |
| Standalone inspector, native host | Its own lockfile; formatting, all-target/all-feature Clippy, compiler check, and all-feature tests |
| Browser, `wasm32-unknown-unknown` | Production WASM app compiler check and release Trunk build with the root lockfile |
| Release, Linux x86-64 Debian Bookworm | Same baseline and browser build, then locked release server/deployment-tool builds inside the configured immutable image |

The inspector is a native application. Browser-only code is verified through
`labello-wasm`; inspector-only features do not imply browser support. Native GUI
and Chromium evidence retain the limits and risk-specific requirements below.

Dependency updates must pass this matrix with both tracked lockfiles on 1.98.0.
Do not repair lockfiles during verification. An MSRV increase requires an
explicit coordinated change to workspace policies, the toolchain pin,
CI/release configuration and images, and current documentation. Optional checks
on newer compilers do not replace this baseline. The external release image
must be verified before rollout as described in [deployment](deployment.md).

## Risk profiles

The script selects profiles conservatively from changed paths. The machine
baseline is shared; the following checks are additional acceptance evidence.
If a change crosses profiles, apply all of them.

### UI and shared rendering

Read [`ui-design-guidelines.md`](ui-design-guidelines.md) and
[`ui-ownership.md`](ui-ownership.md). Add the smallest `egui_kittest` regression
covering behavior, geometry, and AccessKit semantics. Exercise long content and
loading, empty, stale, failure, disabled, keyboard, focus, and overlay states
that the change can affect. Inspect applicable shared states at the viewport,
DPR, zoom, larger-text, and keyboard matrix in the UI guidelines. Native
inspector evidence proves shared egui behavior only; use Chromium for browser
layout, zoom, input, accessibility-tree, networking, cookie, or IndexedDB
claims. Shared-rendering changes require the locked release Trunk build.

For completion input, build the server and release browser distribution and use
the isolated Python environment from the [browser input procedure](stylus-input.md#automated-browser-procedure).
Run `python apps/labello-wasm/tests/completion_input.py --kind bounding_box` and
repeat with `--kind skeleton`. Optional `--width`, `--height`, and `--dpr` select
the browser matrix. This creates disposable synthetic work and checks that
trusted repeated Space keydowns cannot complete successive images, while release
and repress can. It reports only browser settings and aggregate counts; shared
UI tests cover custom shortcuts, focused buttons, review, and migration.

For silent image navigation, run
`python apps/labello-wasm/tests/silent_loading.py --kind bounding_box` and repeat
with `--kind skeleton`, with and without `--review`. The procedure uses the same
private Python environment and disposable production server as the completion
check. It delays next/previous assignment requests and samples the retained
image in memory to detect dimmed or blank frames. `--width`, `--height` and
`--dpr` select the browser matrix; `--zoom` applies actual 200% Chrome tab zoom.
Optional `--artifacts` captures only the
application bars for review evidence. It does not prove migration-specific
transactions, failure recovery or absence of every possible spinner; shared UI
tests and native inspection cover those presentation states.

For Objects/Overview queues, run `python apps/labello-wasm/tests/workflow_items.py
--kind bounding_box` and repeat with `--kind skeleton`. It uses disposable
production data to check cross-image Objects work, C → B → A → B → C history,
separate annotation Overview completion, focused review, review Overview submission
through the shortcut and visible action, and one streak unit per completed item.
Run each kind with `--correct-overview` to select and move an existing box or
keypoint in review Overview, submit the correction, and verify one new version
and one correction receipt. Optional `--artifacts` captures only the workflow
selector. Storage tests cover multi-user handoff,
prelabel replacement, migration transactions, and exact score/replay invariants.

To measure navigation, build the release server and browser distribution, then
add `--server target/release/labello-server --latency-budget-ms 500` to each
Objects/Overview command. This opt-in Chromium check clicks the visible Submit,
Approve and Previous buttons in annotation and review. Timing starts at pointer
release and ends after successful display validation, the new working-image
draw, an enabled primary action and the next animation frame. It fails if any
measured transition reaches the budget and checks that workflow requests start
before their dispatch frame finishes. The probe uses the fixture's fixed
1440 × 1000 viewport at DPR 1 and 100% zoom; pixels remain in browser memory.
It also checks item order and completion through the API. Terminal empty queues
are checked functionally and have no next-item latency sample. These local
synthetic measurements exclude startup and do not establish a production
network or hardware latency guarantee. Record larger-dataset and migration
measurements separately, including their readiness criteria. Include both fresh
forward work and history return while prefetch runs; warm history alone misses
queue contention. Repeat with `--browser firefox` when investigating Firefox or
Zen. Install Playwright Firefox in the same private environment and run with a
display, or the inspector guide's Xvfb setup and `LIBGL_ALWAYS_SOFTWARE=1`.
Record first-use samples separately from warmed operation, and report budget
failures rather than dropping them.

For working-preview decoder changes, run `python
apps/labello-wasm/tests/preview_decode.py --server target/release/labello-server`
in Chromium and repeat with `--browser firefox` under the same display setup.
It loads the built production decoder module and checks asynchronous completion,
RGBA output, malformed input, mismatched dimensions and bitmap cleanup. Client
unit tests cover encoded-size, profile and header validation before allocation;
the workflow matrix exercises decoding through the production WASM app.

For native inspection, follow the
[inspector guide](https://github.com/HULKs/labello/blob/5f5521ae4e2483070e1c1bacbce320d6084ce34e/apps/egui-mcp-inspector/README.md#development-and-verification-loop).
It includes headless startup, MCP readiness checks, independent parallel
instances, and evidence tied to the tested checkout. Headless execution does
not remove the visual checks or replace the Chromium evidence above.

### Browser and WASM

Read [`ui-ownership.md`](ui-ownership.md),
[`ui-design-guidelines.md`](ui-design-guidelines.md), and the browser portions
of [`operations.md`](operations.md). Run the WASM compiler check and locked
release Trunk build. In Chromium, exercise startup plus the affected networking,
credentials, persistence, folder import, responsive layout, input, and failure
paths. Record browser version, viewport, DPR/zoom, accessibility inspection, and
unsupported coverage. Do not infer browser behavior from the native inspector.

For startup performance, build the server and release browser distribution,
then run `cargo run --locked --release -p labello-deploy -- compress-browser
apps/labello-wasm/dist`. Use the isolated Python environment from the
[browser input procedure](stylus-input.md#automated-browser-procedure) to run
`python apps/labello-wasm/tests/startup.py --browser chromium`, then Firefox
with `--browser firefox --headed` under the documented Xvfb setup when needed.
The default benchmark uses five fresh contexts, 50 Mbps per static response
and 40 ms latency per request in one reused browser process. It carries only a
disposable session across contexts. The default `--screen datasets` measures
the first draw of the fixture's recommended-dataset button and verifies that
clicking it opens the dataset. The draw probe uses a fixed point inside that
button at the benchmark viewport, confirmed by an in-memory screenshot.
It fails when median navigation-to-dataset-list-draw time reaches 1000 ms.
Use `--screen restored-image` to carry a workspace preference and measure the
first draw of the restored synthetic image instead. The procedure also checks
logout and session rotation during the WASM download, failed workflow reopens
in both response orders, signed-out and failed startup, font fallback, and
restoration of a dataset that is no longer in the catalog. Use
`--server target/release/labello-server` to measure the optimized server binary.
Reports contain timings,
aggregate sizes and bounded request categories only. Optional `--mbps`,
`--latency-ms`, `--runs`, `--dist` and `--budget-ms` select a measurement profile.
This local network model does not prove production TLS, throughput, API latency
or user hardware; verify those after the authorized browser and Caddy rollout.

Pen-input changes also run the focused production-client checks in
[Stylus input](stylus-input.md#automated-browser-procedure). Record CDP-generated
events separately from scripted DOM events. iPadOS Safari/Firefox support requires
the named physical-device procedure; desktop WebKit is only adapter evidence.

### Web client

The `web` profile covers `apps/labello-web`, the generated contract and recorded
fixtures in `crates/labello-contract` that it consumes, and all
infrastructure paths. Node.js comes from `apps/labello-web/.nvmrc`; npm is the
pinned `packageManager` in `package.json`, and `package-lock.json` is the only
lockfile. The stage runs, from the repository root and then from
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

Scenario names and their fixtures are listed in
[`apps/labello-web/README.md`](../apps/labello-web/README.md). Visual changes
still need the screenshots described in
[visual evidence](#visual-evidence-in-pull-requests), and the full viewport,
zoom and accessibility matrix applies once the design-system package lands.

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
run the baseline, and dependency/workflow/script changes conservatively run the
browser build as well. An unknown path has no profile: if the classifier cannot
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
viewport, DPR/zoom or native scale, tested revision, and whether it came from
the native inspector or Chromium. Record any uncommitted diff at capture time
and its resulting published commit. Refresh evidence when later edits change
the depicted result.

Embed the captures or link directly to hosted artifacts that PR reviewers can
open. Local filesystem paths, inspection claims, test output, and accessibility
trees alone do not satisfy this requirement. Read back the published PR and
check that its evidence links resolve to the intended captures. If safe capture
or reviewer-accessible hosting is unavailable, report the blocker and leave
publication incomplete. Use `Not applicable` only when there is no visual change,
with a brief explanation; browser checks may still apply.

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

An independent human or separately instructed verification agent then
reconstructs the contract from the issue, PR brief or roadmap package, audits
the final diff and proof bundle, and tries to falsify each claim. High-risk review follows
the complete applicable transaction, failure, recovery, authorization,
compatibility, and redaction boundaries. Only after that review and all required
checks pass may an issue be accepted or closed.

## Repository enforcement

The `CI` pull-request workflow exposes descriptive parallel jobs behind the
required `Testing` status check. Its aggregate job is the stable branch
protection contract; the worker job names may evolve without changing that
contract. The workflow has read-only repository permissions and uploads no
artifacts. Repository administrators must configure a branch protection rule
or ruleset for `main` that:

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
HEAD, and streamed GET paths. UI checks additionally exercise real browser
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

From the repository root, regenerate the bundled client's partial OpenAPI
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
