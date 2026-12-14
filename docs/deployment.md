# Release and deployment

Labello publishes stable x86-64 Linux releases through GitHub Actions and
deploys them from a runner inside the production Debian 12 LXC. Release builds
and production deployment use different runners. The deployment runner does
not build code, accept SSH submissions, install packages, or run the deploy job
inside a container.

## Release gates

**The rewrite candidate is not approved for release.** Every gate below is open. Code
review and green CI close none of them. Production keeps running the previous client
until the operator signs them off for one exact tag and commit.

| Gate | Required evidence | Known so far |
| --- | --- | --- |
| Capacity | Signed latency and memory limits, then cold and warm runs on the production hardware ([method](archive/plans/frontend-rewrite/capacity.md)) | No limits are signed. On a shared development host, 100,000 images, ten workflows and nine users gave a claim p95 of 8.0 to 9.2 s and a queue-choices p95 above 19 s |
| Screen reader | Critical workflows and Statistics charts in Firefox with NVDA on Windows | Not run |
| Physical input | iPad Safari with Apple Pencil, a mouse, a trackpad and actual 200% browser zoom ([procedure](stylus-input.md#physical-ipad-procedure)) | Emulated input only |
| Remaining panels | Keyboard and recovery checks for import, export, predictions and command search | Partly covered ([record](archive/plans/frontend-rewrite/ledger/accessibility.md#remaining-qualification)) |
| Remaining parity checks | Close or explicitly accept the [open rows](archive/plans/frontend-rewrite/ledger/README.md#remaining-rows-before-release) | 9 rows open |
| Production data | Upgrade a stopped copy of **every** production dataset and compare it with the deployed release's replay | Generated fixtures only |
| Production guest | TLS, GitHub sign-in, deep links, missing files, API errors and live events through the real Caddy | Not run |
| Backup and restore | A verified full-root backup, a timed complete restore, and the previous release running on the restored data. Include interruptions before and after admission | Transaction tests only |
| Release image | Build and publish the image from the candidate, [verify its exact digest](#release-compiler-and-image-verification) and set `LABELLO_RELEASE_BUILD_IMAGE` | Not built |
| Approval | A named operator and go/no-go owner approve the exact tag and commit | Not given |

Record results privately with the candidate commit, versions, counts and outcomes.
Follow the [redaction rules](operations.md#redaction). A failed, missing or ambiguous
result is a no-go.

## Cutover checklist

**Approving the deployment also admits users.** Publishing a stable release requests a
production deployment. Once the `production` environment is approved, the transaction
backs up, upgrades, checks readiness and goes live without another pause. The archived
roadmap describes a later operator decision, which the deployment manager does not have.
Finish steps 1 through 5 and record a go decision for every gate before
publishing. Check the resulting deployment request before granting approval.

1. Name the operator, the go/no-go owner and the person who may accept data loss after
   admission. Confirm that the `production` environment requires approval.
2. Tell users to submit or discard their work in the old client before the
   cutover and close those tabs. Browser drafts and shortcuts saved per dataset
   do not transfer. A v1.2.5 tab left open needs a
   [manual reload after admission](#product-build-identity).
3. [Stage and rehearse](#stage-and-rehearse-a-release) the exact commit on copies of all
   production data. Time the upgrade and a complete restore.
4. Prepare the guest. Install the candidate `labello-deploy`, the live Caddyfile, the
   [replay reader](#capture-replay-with-the-deployed-release) built from the deployed
   commit, and any approved pose mappings. Verify the reader's path and digest. Check
   free space for a full backup.
5. Choose a time with no running import, export or conversion.
6. Record go or no-go against each gate. On go, run **Release** from
   `main` with `version` and the full rehearsed SHA in `approved_commit`.
   Supplying this optional input stops publication if `main` has advanced
   since approval. Without it, the workflow uses the commit at dispatch.
   Before approving production, match the tag and full source commit in the Deploy
   job name and request summary to the approved immutable release. Stop on a
   mismatch. On no-go, do not publish or approve.
7. After completion, check sign-in, a deep link, an image, progress, Activity and live
   events through the public address. Check the release identity in About.
8. Keep the backup, journal and previous release. After acceptance, remove the candidate
   notices from README, AGENTS and this section.

After candidate data access and before admission, a failed transaction restores the
verified full backup and the previous release. After admission it stays in maintenance for
[manual recovery](#failure-and-recovery). Never point the previous release at upgraded
data. A Labello snapshot cannot restore an installation.

## Trust and ownership

The release workflow verifies the exact `main` commit, builds the server and
browser payloads in a digest-pinned Debian Bookworm container, attests every release asset,
publishes an immutable stable release, then sends an explicit
`repository_dispatch` event. Drafts, prereleases, mutable releases, and tags
that do not resolve to the dispatched commit cannot enter deployment.

The release container runs as UID/GID `1000:1000`, matching the shared build
runner account. Before checkout, it checks that identity and write access to
`HOME`, `RUNNER_TEMP`, `GITHUB_WORKSPACE`, `CARGO_HOME`, and `RUSTUP_HOME`.
GitHub Actions mounts its temporary home at `/github/home`; Git configuration
and npm caches there must remain writable and removable by the runner.
The job sets `CARGO_HOME=/github/home/.cargo` and creates it as the runner user,
avoiding root-owned registry entries baked into the image's default Cargo home.
The image's Cargo/Rustup executables remain available through `PATH`, and
`RUSTUP_HOME` retains the preinstalled pinned toolchain.
Native build outputs, browser assets, and release staging files likewise use
the runner's ownership. Archive entries intentionally retain numeric owner and
group zero for reproducible packaging; this does not change host file ownership.

Before rolling out this workflow on a previously used runner, arrange an idle
maintenance interval and inspect its temporary directory for root-owned entries
left by earlier releases. Repair only the approved temporary paths, preserving
persistent Cargo and target caches. Recheck for active jobs before repair and
verify that the runner account can remove the temporary files afterward. The
workflow does not repair existing ownership or change host permissions.
Inspect existing Labello checkouts too: root-owned `.git`, `target/`, or
`apps/labello-web/` build directories require a separately scoped repair before the unprivileged
job can reuse that checkout.

The Deploy workflow first checks the format of the requested stable tag and
source commit on a GitHub-hosted runner with no repository permissions. It
shows both in the request summary and passes the checked values to the
protected job. This identifies the request for the approver. The release
itself still needs verification on the guest.

The production job runs on the guest as the `hulk` account.
It downloads a pinned GitHub CLI into `RUNNER_TEMP`, verifies the CLI checksum,
checks release immutability and provenance, then streams the verified
deployment bundle to the local Rust transaction manager:

```sh
gzip --decompress --stdout "$RUNNER_TEMP/download/labello-deployment-$VERSION.tar.gz" |
    /var/lib/labello/bin/labello-deploy receive "$REQUEST_ID"
```

`labello-deploy` owns every application, configuration, backup, data-restore,
and admission mutation. The workflow polls only its bounded JSON status. A
systemd user service runs the transaction, so runner loss does not terminate
it.

Routine deployment is rootless. The `hulk` account owns `/var/lib/labello`
and controls only its systemd user services. It must not retain sudo or Docker
access after guest provisioning. Root performs the one-time setup needed to
create the deployment tree, enable user lingering, install host packages, and
allow unprivileged binding to ports 80 and 443.

This simple account model has a sharp trust boundary: the deployment runner
can read the production configuration and data because it is also the service
account. A restricted organization runner group should therefore allow only
`HULKs/labello/.github/workflows/deploy.yml@refs/heads/main`. A
repository-scoped runner cannot join such a group. Until it is registered at
organization scope, its private label, the protected `production` environment,
the `repository_dispatch` trigger, and the `main` ref check provide weaker
defense. Never allow pull-request CI to select this runner.

## Required GitHub configuration

Enable immutable releases before the first stable publication. GitHub applies
that setting only to future releases. The release workflow publishes a draft
with all assets and then makes it stable; it refuses to dispatch deployment
unless GitHub reports the result as immutable.

Create these repository environments:

- `release` protects stable publication. The release job uses Linux x86-64
  runners from the HULKs organization `Default` group.
- `production` protects the deploy job and should require an operator
  approval until the deployment has completed its rollout period.

Set these repository variables without recording their values in tracked
files or issue text:

| Variable | Contract |
| --- | --- |
| `LABELLO_RELEASE_BUILD_IMAGE` | Verified Rust 1.98.0 Bookworm build image pinned with `@sha256:<64 hexadecimal digits>` |
| `LABELLO_DEPLOY_RUNNER` | Private label for the runner inside the production guest |

Runner names, custom labels and groups, hostnames, addresses, and private
registry locations are operational data. Do not put their values in Git,
release assets, workflow output, issue comments, or screenshots. `Default` is
GitHub's standard organization runner group, not private infrastructure data.

## Release compiler and image verification

Build `deployment/release/Containerfile` from the repository root. It pins the
Rust 1.98.0 Bookworm image by digest and includes rustfmt, Clippy and the
system libraries and fonts for Playwright Chromium. The release workflow
installs the Node version from `apps/labello-web/.nvmrc`. Keep the compiler tag aligned
with `rust-toolchain.toml` when updating the baseline. The retained
`deployment/guest/github-runner-base/Containerfile` is historical upstream
reproduction input and is not a Labello build entry point.

Run **Release build image** manually from `main` in GitHub Actions. Its
`release` environment job needs write access to the repository's existing
container package. It publishes only the compiler image, with a unique tag
for that run and attempt. Check the source commit and manifest digest in the
job summary. The workflow leaves the selected build image, application
releases and production unchanged.

Before changing `LABELLO_RELEASE_BUILD_IMAGE`, pull that exact published
digest and test it in an isolated checkout. Run `rustc --version`,
`./scripts/verify.sh all`, and the locked release server/deployment-tool build
inside that image. Record the tested
source commit, image digest, compiler and tool versions, commands, and results
in the private rollout record. Keep registry locations and runner details out
of public evidence. An unavailable or older image is an unmet rollout check.

Run these checks with `--user 1000:1000`, a runner-owned checkout and temporary
home, and the same environment as the release job, including its `CARGO_HOME`.
Verify dependency downloads into the fresh Cargo home and selection of the
image's pinned Rustup toolchain. Exercise the versioned browser build and release
packaging as well, then check that all generated files have UID/GID `1000:1000`
and that the runner account can remove the temporary home and release staging
tree. Use disposable validation data without publishing assets or dispatching
deployment. A root-only build does not satisfy the image verification contract.

The release workflow validates a complete SHA-256 image reference and runs
canonical verification before payload compilation. The image rollout checks
above establish its compiler and tool prerequisites.
Changing the source Containerfile alone does not update the external image or
the repository variable; both publication and verified configuration are
required before rollout. Future baseline changes follow the coordinated
[compatibility contract](verification.md#rust-compatibility-contract).

## Release assets

The manual release input must be canonical stable SemVer, such as `v1.2.3`.
The release job refuses leading zeroes, suffixes, an existing tag, an existing
release, a dirty checkout, or a commit other than the fetched `main` head.

Both rehearsal and publication build the server through
`deployment/release/stage-cutover`. Its Cargo override strips the server's
symbol table because LLVM can vary private symbol names between builds of
the same commit. This reduces the detail available in native backtraces.
The deployment manager, upgrader and ordinary development builds keep their
usual settings. Compare the signed payload files with the rehearsed files
before approving deployment. Investigate any difference before proceeding.

Each release contains:

- `labello-server-x86_64-linux-<version>.tar.gz`;
- `labello-browser-<version>.tar.gz`;
- `labello-deployment-<version>.tar.gz`, containing the exact tree accepted by
  `labello-deploy`;
- `release-metadata-<version>.json`, inventorying the payload names, hashes,
  tag, and source commit; and
- `SHA256SUMS`, inventorying every other asset and excluding itself.

The browser payload contains `MANIFEST.sha256`, which inventories every other
browser file and excludes itself. It also contains `release.json` with the
release tag and source commit. The deployment bundle contains a separate
`release-manifest.json` for every extracted server and browser file. The Rust
manager rejects missing, additional, duplicate, non-regular, non-UTF-8, unsafe,
or hash-mismatched files and confirms that the browser inventory names the
same release.

The release builds the web client and server with the same tag and commit. Before
creating the inventories, `labello-deploy compress-browser <browser-root>` adds
deterministic Brotli and gzip files beside the HTML, CSS and JavaScript.
Both compressed variants enter the inventories and attestations. Release
metadata and already compressed fonts stay in their original formats.

The release workflow generates GitHub build-provenance attestations for every
asset. Deployment requires the `HULKs/labello` repository, the release workflow
path, `refs/heads/main`, and the exact dispatched source digest. The deploy job
does not read the checksum or metadata files until their attestations have
passed. The read-only Rust `verify-release` command then rejects unexpected or
duplicate checksum paths and requires the metadata payload names and hashes to
match that checksum inventory exactly.

## Guest layout

The stable root is mount-friendly:

```text
/var/lib/labello/
  bin/labello-deploy
  bin/replay/<commit>/labello-replay-capture
  data/                         complete datasetsRoot; may become a mount
  config/                       operator-edited source configuration
  configurations/
    <release>/                  immutable configuration generation
    current -> <release>
  releases/
    <release>/
      server/{labello-server,labello-upgrade}
      browser/
    current -> <release>
  backups/<request>/
  requests/<request>/journal.json
  state/deploy.lock
  caddy/
    live/Caddyfile
    maintenance/Caddyfile
    current -> live|maintenance
```

`data/` includes `.labello-server/auth.json`, private import state, every
dataset, images, events, caches, keybindings, and committed provenance. A
later mount must use this exact location and preserve the `hulk` UID/GID,
ordinary permissions, atomic rename, file and directory sync, and available
space required by import.

Operators edit only `config/`. Each transaction copies and verifies it as
`configurations/<release>` before candidate data access. The release and
configuration links always move together, so executable rollback uses the
matching configuration. Published release and configuration generations are
never edited in place.

The complete Debian 12 LXC source, pinned HULKs runner resources, package list,
Labello release-image layer, rootless hardening, mount preparation, and
user-service installation procedure are in
[`../deployment/guest/README.md`](../deployment/guest/README.md).

## Transaction contract

`receive` validates a bounded request ID and a bounded POSIX tar stream, writes
the candidate below a private `incoming/<request>` directory, verifies the complete candidate
inventory and flushes the initial journal. Under the deployment lock it renames
the complete directory into `requests/` and syncs both parents. It then starts
`labello-deploy@<request>.service`. It never replaces an existing request.

The worker takes an exclusive host lock and advances one flushed journal:

1. Switch Caddy to maintenance and reload it.
2. Stop Labello through its graceful systemd user-service shutdown and wait for
   the process to exit.
3. Inventory the stopped source, copy the complete data root, including
   dot-directories and empty directories, to a request backup, then require the
   source and copy to match the pre-copy inventory.
4. Record file hashes, entry types, and permission modes, then sync the backup
   tree.
5. Publish the no-replace release and configuration generations.
6. Flush `candidate_data_access_started` before switching generations or
   starting the candidate server. Upgrade each dataset and compare its replay with
   the previous release's reader.
7. Restart the server and poll the loopback deployment-readiness route for the
   exact tag and source commit.
8. Flush `admission_started` before switching Caddy to the live configuration.
9. Reload Caddy and mark the transaction complete.

The journal phases exposed by `status` contain only the request ID, release
identity, barriers, phase, and a bounded failure category. They never contain
paths, command output, request bodies, credentials, dataset contents, or probe
data.

### Failure and recovery

Workers and boot recovery read the complete set of published request journals
under the host lock before changing the gateway, server, generations or data.
If the manager cannot lock and read the complete inventory, it selects
maintenance, requests the gateway reload, and exits before restoring data or
admitting a request. This includes an older receiver interrupted after it
created a published request directory but before it wrote its journal. Preserve
the incomplete directory and all other requests for operator inspection.
One unfinished transaction owns recovery. A newly received request waits for
that transaction to finish or roll back. At the start of maintenance the owner
records a digest of all other request IDs that have crossed admission. An
unchanged digest permits recovery even when earlier releases were admitted.
Another admission, multiple unfinished owners, or any manual-recovery record
requires operator recovery and preserves the data root. A legacy journal
without this digest can recover automatically only when no other request has
crossed admission. Request names and timestamps do not establish ordering.

After the maintenance transition begins and before candidate data access, a
failure keeps the data untouched, selects the previous release and
configuration when one exists, and remains in maintenance mode. A failed first
installation has its own `first_install_failed` terminal state. Boot recovery
leaves Caddy live only for a receipt-only request whose worker never began that
transition.

After candidate data access and before admission, the manager stops the
candidate, verifies the backup again, clears only the managed data directory,
restores every verified entry, selects the previous executable and
configuration, and restarts it. A first installation restores the original
data but has no previous executable to start.

At `admission_started` and later, automatic data restoration is forbidden. A
failure enters `manual_recovery`. The worker durably selects maintenance and
attempts a gateway reload. Every later recovery enforces the maintenance link
and requests a reload of an already running gateway. Caddy starting at boot
reads the maintenance link. New workers remain fenced. Preserve the journal, backup, failed release,
configuration generation, and logs. Keep Caddy in maintenance, determine
whether writes reached admitted traffic, and follow the full-root restore rules
in [Operations](operations.md#backup-and-restore). Do not edit the journal or
point an older binary at migrated data.

At guest boot, `labello-deploy-recover.service` examines every nonterminal
journal before the Labello server starts. An uncertain pre-admission candidate
is restored from its verified backup. A post-admission journal becomes
`manual_recovery` and blocks the server. Boot recovery never resumes a new
candidate automatically. A request that never advanced beyond durable receipt
has not changed a symlink or service; recovery records its previous release and
leaves that live deployment untouched.

## Readiness and admission

`GET /deployment/readiness` is public because the local transaction manager
cannot use a browser session. The API normally binds to loopback, and Caddy is
the only network path. The response contains only:

- service and compiled release identity;
- current persistence schema version; and
- `ok` or `failed` for dataset inventory readability and authentication-store load.

The probe does not create, rename, or write any data. It does not prove free
space, write capacity, a representative dataset read, import filesystem
features, OAuth reachability, or browser networking. The transaction separately
verifies the browser inventory and the operator must monitor capacity.

## Caddy

The tracked user service runs Caddy as `hulk`. The one-time guest sysctl allows
unprivileged processes to bind ports 80 and 443. Caddy terminates TLS, removes `/api`
before forwarding to the loopback API, and serves the web client. Application routes
return the HTML entry page, and a missing file returns 404. Files under
`/_app/immutable/` are cached for a year, and everything else is revalidated.

The maintenance configuration returns 503 for every network request. The
transaction manager calls only the loopback API while maintenance is active.

Caddy flushes `/api/events` as events arrive. A signed-in probe should receive the
initial resync immediately and a heartbeat after 15 seconds.

## Outbound access

The deployment guest needs outbound HTTPS access to GitHub release, API, and
artifact hosts plus the Sigstore trust and transparency endpoints used by
`gh attestation verify`. Caddy also needs DNS and outbound access to the
configured certificate authority when it manages public TLS certificates. The
guest does not need inbound SSH for automation. Operator SSH access is outside
the release path and should follow the normal restricted administration
policy.

## Rollout checklist

Before the first production release:

1. Complete the guest setup and remove `hulk` from `sudo` and `docker`.
2. Enable immutable releases and create the two protected environments.
3. Set the two repository variables without exposing their values.
4. Confirm the deployment runner cannot accept pull-request CI.
5. Verify the data mount, ownership, capacity for a full backup, TLS, OAuth,
   and exact browser origin.
6. Start a release with canonical `vX.Y.Z` input.
7. Record the exact release workflow SHA, source commit, deploy run, request
   ID, terminal phase, readiness result, and backup verification result.
8. Perform a restore drill before treating rollback as operationally proven.

A local transaction test does not prove the real guest's mounts,
systemd user manager, Caddy TLS, GitHub environment rules, or runner-group
restriction.

## Product build identity

Release publication compiles `LABELLO_RELEASE_TAG` and `LABELLO_SOURCE_COMMIT` into the
server and the web client. The public read-only `/build-information` route reports the
server's identity, and About shows both. With both values present, SvelteKit uses
`<release tag>-<source commit>` as its version so rebuilding the same release
does not timestamp the HTML entry point or version manifest. The production bundle
check verifies that version before packaging. Missing values mean a development build.

When the identities differ, the Svelte client saves its work and reloads
once. If they still differ, or the client cannot confirm the save, it asks
the user. Rehearse the transition with a tab from the previous release open.

For the first Svelte deployment, the v1.2.5 updater expects a WebAssembly
preload in the new entry page. It can show **Web app and server builds
differ** and stay on the old screen. After admission, reload the page with
the browser's Reload command or reopen the site. Check that the Svelte
client loads and About shows matching builds. Reloading cannot recover
unsent edits from the old client.

Model execution runs on the server. Configure it as described in [prelabels](prelabels.md).

### Rehearse and admit a v4 dataset

Keep the service stopped and hold the deployment's single-writer guard. Create
and verify a full-root backup, including private controls, auth and image bytes.
Run the migration with the candidate release. Build the operator binary with
`cargo build --release --locked -p labello-storage --bin labello-upgrade`.

This procedure checks the generation being migrated. For a dataset already
admitted by this release, later claims and edits change its event log.
`labello-upgrade report` checks the staged generation and can reject that
changed log. Repeating `upgrade` returns the migration report. Neither command
provides a current inventory after new writes. For later deployments, stop
the writer and [compare replay captures](#capture-replay-with-the-deployed-release)
from the deployed and candidate readers. Preserve the journal and investigate
any mismatch. A mismatch during migration or before admission blocks release.

1. Preserve the verified raw backup. On a disposable clone, use the deployed
   release to open each dataset and finish any v2-to-v3 and review-policy
   migrations. Stop the writer. [Capture replay with the deployed release](#capture-replay-with-the-deployed-release)
   from this normalized generation. Make both rehearsal copies from that same
   stopped root, keeping each dataset beside its copy of the private
   `.labello-server` tree.
2. Run `labello-upgrade report DATASET` on the baseline. Retain its counts,
   replay digest, ambiguous task/image pairs and target revision digests.
3. Run `labello-upgrade upgrade CANDIDATE_DATASET`. Repeat the command after
   interruption. It resumes the recorded generation and leaves admission closed.
   Inspect `colours.changes` in the v4 journal for the class IDs and exact color
   substitutions. Review any `paletteCapacity` warnings in the cutover log
   and journal for the closest affected pair and its distance. Require `colours.complete` before converting historical work
   or activating. If the color step stops, repeat `upgrade` on the same copy.
   If the configuration hash differs from both recorded generations, keep the
   service stopped and restart from the verified full-root backup.
   For each entry in `ambiguous_images`, inspect the historical evidence and the
   task's proposed layout in `labello.dataset.toml`. To select that revision
   for future work on this image, run
   `labello-upgrade map CANDIDATE_DATASET TASK_ID IMAGE_ID REVISION_DIGEST [SLOTS_JSON]`.
   Copy the digest from `target_revisions` for that task. For history from a retired
   pose task without a target revision, pass `historical-only` to preserve it
   read-only. Saved pose edits alone can require a mapping, including on images outside the index. Map every reported slot to null for a historical-only target. Repeat the same command
   after an interruption. If `historical_slots` lists names for the pair,
   supply a JSON file mapping every listed name to a distinct target slot ID
   or `null` to retire it, for example `{"nose":"snout","old-tip":null}`.
   To rehearse the complete set of approved choices together, run
   `labello-upgrade map-plan CANDIDATE_DATASET PLAN_JSON` after `upgrade`.
   Use the deployment plan format below and include every ambiguous pair,
   even when a previous `map` command has already sealed a choice. The
   operator validates the full set before recording any new choices. After
   an interruption, repeat the same plan and check that `work.complete` is
   true. This step leaves writer admission to `activate`.
   The journal retains the choices for future conversion. If the layout is unsuitable,
   keep the dataset offline. To correct a sealed choice, restart on a fresh
   clone of the verified backup. Historical geometry keeps its original encoding.
4. Run `labello-upgrade verify BASELINE_DATASET CANDIDATE_DATASET` on the two
   disposable copies. Verification applies the same mapping and artifact checks as activation. The verifier exercises the statistics reader, which may
   persist a scoring window in each copy. It compares event prefixes, index
   records, unchanged dataset and private server files by relative path and
   content, snapshot member hashes, task counts, statistics and export capture
   manifests for each
   task/class selection. The export comparison includes payload hashes and
   omissions. Pass an optional fourth argument naming a JSON array of
   `ExportOptions` to compare production-specific split or multi-class selections.
5. During cutover, close ingress. Repeat normalization and capture with the
   deployed release for each dataset, then keep the writer stopped. Once the
   deployment journal records candidate access to the root, run the rehearsed
   upgrade on that exact generation.
   Repeat the approved mapping commands on that dataset and reconcile the reports.
   Require `work.complete` in the journal. Compare the old-release capture
   with a fresh replay of this stopped production dataset.
   After the release operator accepts the results, run
   `labello-upgrade activate DATASET BASELINE_CAPTURE` for each dataset. Start the service
   behind maintenance, verify release identity and perform the admission checks.

Use the v4-aware deployment manager throughout cutover and recovery. Before
switching either release symlink it checks the schema of every dataset against
the selected release manifest. Legacy manifests support through v3. Readiness
checks the dataset configurations and v4 admission records. The manager sends
a BLAKE3 digest of the sorted dataset IDs captured before restart. Readiness
fails if the server opens a different inventory. Compare the dataset
list using an account with access to the expected datasets before opening ingress.

After activation, close ingress, stop the writer and preserve a full copy of
the upgraded root with all post-backup writes. Restore the verified pre-cutover
full-root backup, select the previous compatible release and check its dataset
inventory behind maintenance. Reconcile post-backup work from the preserved
copy before reopening ingress. Keep existing snapshots.

#### Capture replay with the deployed release

Use the deployed server's source commit for the baseline executable. Build the
same capture driver against both releases so each uses its own event decoder,
review policy, export eligibility and scoring implementation. From the candidate
checkout, set `DEPLOYED_SHA` to the verified commit from the deployed release.
Store captures outside the datasets root.

```sh
mkdir -p target/scratch
capture_source=$(mktemp -d -p target/scratch)
git archive "$DEPLOYED_SHA" | tar -x -C "$capture_source"
mkdir -p "$capture_source/crates/labello-storage/src/bin"
cp -R crates/labello-storage/src/bin/replay "$capture_source/crates/labello-storage/src/bin/"
cp crates/labello-storage/src/bin/labello-replay-capture.rs "$capture_source/crates/labello-storage/src/bin/"
CARGO_TARGET_DIR="$PWD/target" cargo build --release --locked --manifest-path "$capture_source/Cargo.toml" -p labello-storage --bin labello-replay-capture
cp target/release/labello-replay-capture "$capture_source/old-capture"
"$capture_source/old-capture" "$STOPPED_DATASET_COPY" > "$BASELINE_CAPTURE"
CARGO_TARGET_DIR="$PWD/target" cargo build --release --locked -p labello-storage --bin labello-replay-capture
target/release/labello-replay-capture "$UPGRADED_DATASET_COPY" > "$CANDIDATE_CAPTURE"
target/release/labello-replay-capture compare "$BASELINE_CAPTURE" "$CANDIDATE_CAPTURE"
```

Capture the normalized v3 source or the current active v4 source before upgrading
it. A pre-checkpoint v4 baseline must include its active journal, current
configuration, index and schema. The driver replays
the image logs directly. It reads historical scoring windows without opening a
new window or loading cached image states. Comparison prints the baseline and candidate
population sizes and counts of missing, added or changed rows. Each image's
workflow digest includes its effective reviews and export omission reason.
Object-version digests cover geometry, identity, attribution and provenance.
For logs with a work checkpoint, the reader hashes the original event prefix
and compares the current replayed outcomes. A later reservation alone can
leave these outcomes unchanged. Use the full backup inventory to check for
changes to the files themselves.

Repeat against each stopped production dataset before admission. If a command
fails or a category has any mismatches, keep the service stopped, retain both
captures and investigate on fresh copies of the verified backup. Complete the
export manifest comparison in the maintenance procedure as well.

### Stage and rehearse a release

The release engineer runs the following in a clean checkout of the candidate
commit, using the repository Rust toolchain and the Node version in
`apps/labello-web/.nvmrc`. Choose a new directory under `target/scratch`.

```sh
mkdir -p target/scratch
deployment/release/stage-cutover v1.2.3 target/scratch/candidate
```

This stages an unsigned local candidate with the same script as the release workflow. Vite and Cargo receive the same release
tag and checkout SHA. The stage includes the server, offline upgrade operator,
Svelte entry point, immutable chunks, browser inventory and a schema-2 release
manifest. Older deployment managers reject this schema.

Use an isolated guest with a disposable deployment root for qualification.
Install the candidate manager at `bin/labello-deploy`. Build the baseline
capture driver against the previous release commit as described above and
install it at `bin/replay/<previous-source-commit>/labello-replay-capture`.
Verify the source and binary digest in the private rehearsal record. The
previous release manifest identifies the reader. **Every later release needs this too**
when the installation has datasets: without the reader for the release being replaced,
the transaction fails and rolls back. Install the live Caddyfile.

For datasets with ambiguous pose history, the data owner must approve the
mapping on a stopped copy first. Put those choices in
`config/mappings/<dataset-id>.json` before receipt. Each element of this JSON
array has string fields `task`, `image`, and `revision`, plus an optional
`slots` object mapping historical names to target IDs or null. Include exactly
one entry per task and image in `ambiguous_images`, including images outside
the current index. Use the reported revision digest or `historical-only`
for a retired task. List each historical name once. Each retained name must
map to a distinct slot in the selected revision. Omit `slots` only if no
names were recorded. Duplicate pairs, repeated names, extra fields and
choices that conflict with an earlier decision stop the upgrade.

Use the same approved file for rehearsal and receipt. The worker reads
the immutable configuration generation and calls the candidate operator's
`map-plan` once per dataset with a plan. Install a deployment manager and
upgrade operator that both support this command. A missing plan leaves any
unresolved choices blocking activation.

Feed the staged directory as a tar stream to the rehearsal guest's
`labello-deploy receive REQUEST_ID`. Behind maintenance, the worker verifies
the full backup and flushes the first-access barrier. For each dataset it then
normalizes v2 and review policy with the source reader, captures its replay,
runs the candidate upgrade and mapping commands, and compares replay during
activation. Capture includes committed scoring records in
`.labello/scoring/windows.jsonl` after the legacy history. An interrupted tail
stays untouched. Captures contain digests and remain under the request
directory. After all activations, the worker checks identity and inventory
through loopback readiness before flushing the admission barrier.

The release engineer and data owner must repeat the drill on a stopped copy
of **every production dataset**. Follow the export and private-file comparison
above on a separate pair of disposable roots. The verifier may append a new
scoring window. Keep those writes out of the replay and activation drill.
Run `python3 deployment/caddy/test_cutover.py` with the guest Caddy version on
`PATH` (or set `CADDY` to its executable). The test exercises the
[live Caddyfile](../deployment/caddy/live/Caddyfile) with a disposable backend.
It checks deep links, precompressed HTML, CSS and JavaScript, cache policy,
missing chunks, API errors and immediate event delivery. Also check authenticated
SSE resync and heartbeat through the gateway with the candidate server.
Interrupt the worker on both sides of each barrier. Before admission, verify
the restored full-root inventory including modes, hidden controls and empty
directories, and the previous executable and configuration. After admission,
preserve all writes and rehearse operator-led reconciliation on a copy. Record
source and candidate SHAs, binary digests, counts, mismatch totals, barrier
states, guest checks and restore results privately. An unresolved comparison,
missing production copy, unqualified guest or absent operator authorization
blocks switch-over. Generated fixtures qualify only the paths they exercise.
