# Persistence and recovery

This document defines the current on-disk authority, compatibility, atomicity,
and recovery contract. The code and storage/domain tests remain the executable
source of truth. See [Operations](operations.md) for backup, restore, upgrade,
and incident procedures. [Event history](event-history.md) details current
workflow events, exact retries, and historical replay compatibility.

## Root layout

```text
<datasetsRoot>/
  .labello-server/
    auth.json
    users/<user-id>/keybindings.toml
    imports/
    exports/<job-id>/
    prelabels/<dataset-id>/
  <dataset-id>/
    labello.dataset.toml
    labello.schema.json
    images-index.json
    images/
    annotations/<image-id>/
      events.jsonl
      state.json
    users/<user-id>/
      keybindings.toml
    .labello/
      scoring/windows.jsonl
      scoring/focus-v1.json
      imports/<import-id>/
        manifest.json
        source-objects.jsonl
      migrations/schema-v2-to-v3/
        journal.json
        generations/
      snapshots/<snapshot-id>/
        manifest.json
        ...
```

Import job workspaces and API control records below
`.labello-server/imports` have additional internal files. Their layout is
storage-private and must not be consumed directly by API, UI, operator scripts,
or external integrations.

## Uploads to indexed paths

Uploads reject managed configuration, annotation, user and private metadata paths
and symlinked parent directories. An upload to an indexed path reconciles it immediately, including when
`ingest=false` defers discovery of new paths. Identical content keeps its image
ID. Changed bytes take the image ID derived from their BLAKE3 digest. Other
paths for the old content retain its identity and history. If the new content
already exists, the uploaded path becomes another path for that image.

Storage serializes each multipart request with ingestion. The last field for a
path supplies its final bytes. Storage checks indexed replacements before
staging the files. It syncs all temporary files before the first destination
rename and keeps the previous index until the file writes finish.
It reconciles the final paths by digest, preserving the existing image record,
display name, and imported split memberships when a digest moves. A deferred
upload records every destination for a digest already indexed or retained,
and for a digest replacing an indexed path in that batch. Discovery of other
new images waits for ingestion.

Each file rename is atomic. If a write fails or the server stops before index
publication, retry the request or run ingestion to reconcile the files on disk
against the previous index. Ingestion ignores temporary file suffixes and reports
unreadable entries. It preserves the indexed locations beneath an unreadable
directory after a permission or other I/O failure. A missing root or subtree
counts as absent. A temporarily unmounted root can therefore detach records.
Remount it and run ingestion to restore the records and their labeling progress.

When the last indexed copy disappears from a successfully scanned root or is
replaced by an upload, the index moves its complete record to `detachedByHash`.
This includes the last known canonical and duplicate paths. A genuine deletion
therefore removes the image from active counts, assignments and export selection.
Its events and import provenance remain on disk. Snapshots include detached
records and their event logs and replayed state. Rediscovering the same digest
reactivates the record with its observed locations, original name, identity and
split memberships. Schema v2 and v3 indexes without the optional detached map
load with an empty map. Records already lost before this change require a
backup to recover their original index metadata.
Image file and preview reads verify the digest.
A request that publishes dataset-visible changes emits one invalidation after
its writes finish, including when a later step fails.

Directory ingestion discovers files across all configured roots before removing
stale paths. Server-folder ground-truth import groups source images by digest
and builds a fresh index before publishing the new dataset.

## Artifact authority

| Artifact | Classification | Recovery rule |
| --- | --- | --- |
| `.labello-server/auth.json` | Authoritative secret authentication/session state | Restore only from the matching full-root backup; never log, publish, or merge it |
| `.labello-server/imports/` | Authoritative private in-progress import, reservation, upload, and API control state | Let startup recovery reconcile it; do not delete apparently stale workspaces manually |
| `.labello-server/exports/` | Private derived captures, job state, and verified archives | Startup interrupts unpublished jobs and preserves completed artifacts until expiry; never edit job records or publish partial files |
| `.labello-server/prelabels/` | Private durable hint generations, pause/run state and signing keys; derived indexed result files | Preserve in full backups; use authenticated reset/retry commands and automatic interrupted-run recovery; omitted from snapshots |
| `labello.dataset.toml` | Authoritative dataset configuration, workflow definition, and role state | Valid supported schema required; restore rather than hand-edit damaged data |
| `images-index.json` | Authoritative image identity, hash, path, and metadata index | Valid supported schema required; image-directory contents alone do not reproduce stable identities |
| `images/` | Authoritative image bytes addressed by the image index | Include in full backups; omitted from Labello snapshots |
| `annotations/<image-id>/events.jsonl` | Authoritative append-only audit and workflow history | Replay in sequence; never truncate, reorder, merge, or edit by hand |
| `annotations/<image-id>/state.json` | Derived, rebuildable cache | Rebuilt automatically when absent, stale by event sequence, on a supported older schema, or with an older review projection generation |
| `labello.schema.json` | Generated schema bundle | Regenerated during dataset initialization, supported artifact migration, configuration saves, and before the first event publication by each repository instance; do not treat it as annotation authority |
| `.labello-server/users/<user-id>/keybindings.toml` | Authoritative personal shortcuts, pan-drag modifier, and queue-exhaustion preference shared across datasets | Include in full-root backups; omitted from dataset snapshots |
| `<dataset-id>/users/<user-id>/keybindings.toml` | Preserved legacy dataset-specific shortcuts | Retain for rollback. The current server does not read them as settings |
| `.labello/imports/<import-id>/manifest.json` | Authoritative committed import provenance | Must match the dataset and directory import ID |
| `.labello/imports/<import-id>/source-objects.jsonl` | Authoritative committed source-object audit record | Preserve with its manifest and event history |
| `.labello/migrations/...` | Durable migration journal and staged generation | Recovery state until migration completion; do not remove during an interrupted migration |
| `.labello/snapshots/` | Derived annotation/audit packages with per-image event cuts | Downloadable but not directly restorable; retain according to operator policy |
| Statistics and process caches | Derived | Recompute or invalidate after authoritative writes |
| `.labello/scoring/focus-v1.json` | Authoritative 20-minute focus selections with per-window winner, rule version, and boost. Legacy entries imply backlog rule 1 and 25 percent | Preserve in full backups and snapshots; retain original bytes. Never discard as a cache |
| `.labello/scoring/windows.jsonl` | New focus selections, one newline-terminated entry per observed interval | Append and sync before awarding points. Replay after legacy history. Discard only an interrupted final line. Include in backups and snapshots |

Focus rule 3 adds `pass` (`objects` or `overview`) whenever a task wins. A
window without a winner and task-wide rules 1 and 2 omit it. Inconsistent
task/pass combinations fail validation before recovery. The first new
selection after upgrade records rule 3 prospectively. Earlier selections and
per-image events retain their original bytes. Readers limited to rule 2 cannot
score or publish scoring submissions once a rule-3 record exists. Preserve
the journal and use a compatible reader. See [Contribution scoring](scoring.md).

A reader that encounters an unsupported rule version in either focus history file leaves the journal intact, including any interrupted final line. Recovery and scoring resume once a reader validates the complete history. Recovery holds the scoring lock through truncation and the file and directory syncs, even if the request is cancelled. A later request can then append safely.

Browser IndexedDB/local-storage drafts and availability caches are recoverable
client conveniences. They are outside the server root and never authoritative
workflow state.

Global shortcuts use the existing versioned TOML `KeybindingSet` shape. Reads
validate the owner and normalize supported missing bindings. Writes validate the
current schema, serialize through a shared process-local lock, and use the
existing atomic replacement primitive. One server process per root is required.
An interrupted replacement leaves either the previous complete value or the new
complete value; temporary artifacts are not authoritative.

An account without global settings starts with the defaults. Shortcuts an older release
saved per dataset are not carried over.

The optional global preference `continueWithOtherWorkflows` defaults to false.
The server omits false on save. Workflow selection, most recent display, and
the confirmed-item dwell live in session memory and reset across restarts.
Scheduling uses the existing atomic dataset configuration's `switchDwell`
field. The scheduler version follows the server release for all datasets.
Rollback restores that release's scheduling policy with its original
`imbalance` settings.

Mouse-button shortcuts retain the existing keybinding record shape and schema
version. The `key` strings `MouseRight`, `MouseExtra1`, and `MouseExtra2` identify
right-click and mouse buttons 4 and 5; modifier fields have the same meaning as
for keyboard bindings. Existing keyboard-only settings continue to load.
Older clients/servers that do not recognize these names cannot use settings
containing mouse bindings.

## Write and transaction boundaries

IDs and relative paths are validated before filesystem access. Dataset
repository JSON/TOML and event log replacements use a temporary file. The
writer flushes pending writes and syncs the file before atomic rename. If
either step fails, the previous file remains in place. Directory sync follows
rename where required by the operation. Event mutation transactions follow
this sequence.

```text
load and authorize
  -> acquire the per-image process-local lock
  -> reload exact current state
  -> validate and simulate the full event batch
  -> atomically replace events.jsonl with the appended sequence
  -> replay/update state.json
  -> invalidate derived caches
```

The event append is the authoritative commit. If cache publication fails or a
process stops after that boundary, later state loading replays the event log.
No transaction spans multiple server processes, multiple dataset roots, or an
external backup tool.

Administrative configuration and membership share one TOML replacement. Writers
complete artifact migration, acquire the configuration write guard, reload current
state, validate, then publish. Configuration revisions hash the canonical serialized
dataset configuration with BLAKE3. Image-index changes and derived files do not
participate. The server stores no revision marker. Schema copy acquires the root
publication lock before the source configuration read guard and holds both through
destination initialization. Model selection takes its prelabel configuration guard
before the dataset write guard and releases both before workflow preparation.

Migration transactions complete artifact migration, acquire the repository
configuration read guard, load and authorize current configuration, then acquire
the image lock. They retain both guards through event publication and cache
updates. Dataset configuration publication takes the matching write guard, so
a guide/task/role change either precedes command validation or waits for its
commit. This configuration-before-image order also covers explicit companion
reconciliation and administrator migration repair. The guard is process-local;
external configuration-file edits do not participate in this serialization.

Image-index publication is serialized with replacement of the shared parsed
cache. Dataset-root mutation locking coordinates normal dataset creation and
import publication only inside one process. Running multiple server processes
against one root is unsupported even when the backing filesystem is shared.

Import builds a complete dataset below the same root, verifies event replay and
sealed output, and publishes with one atomic no-replace directory rename.
There is no partial merge into an existing dataset.

## Schema compatibility

New datasets use version 3. Version 2 enters the existing v3 migration. An
operator can then upgrade an individual dataset to version 4. Current artifacts must carry `schemaVersion`. Unknown older or newer
versions are rejected rather than guessed.

Version 2 event entries are decoded through explicit wire types and upcast for
current replay. Dataset configuration, image indexes, generated schema,
keybindings, and state caches migrate through
`.labello/migrations/schema-v2-to-v3`. The journal records a prepared
generation and each publication phase so a later access can resume after
interruption. State caches are rebuilt from event history during migration.

Current dataset configuration writes assignment balance directly as
`imbalance.maxDifference`. Ratio configuration cannot be converted to an
equivalent absolute window without an operator choice. Before upgrading,
replace `imbalance.maxRatio` in version-2 or version-3 dataset files with an
explicit `maxDifference`; loading rejects ratio and tagged-policy shapes. This
configuration change does not alter historical event bytes.

An upgrade is one-way unless a release explicitly documents reverse
compatibility. Preserve a full pre-upgrade backup; rollback means restoring
that backup, not changing `schemaVersion` fields manually.

## Recovery behavior

### State cache

Loading an image compares `state.json` with the image ID, supported schema, and
last event sequence. The current review projection generation must also match,
so a same-sequence cache from before review-round tracking is rebuilt. Missing or stale state is replayed from `events.jsonl` and
written back when appropriate. A malformed authoritative event prevents replay
and requires backup restore or maintainer-led forensic repair.

### Artifact migration

The repository validates an existing migration journal, verifies staged-file
hashes, resumes the next incomplete publication phase, rebuilds state caches,
and records completion. A completed journal is retained as evidence. Unknown
files must not be substituted into its generation.

### Operator-controlled v4 upgrade

Run `labello-upgrade` against one stopped dataset at a time. The journal at
`.labello/migrations/schema-v3-to-v4/journal.json` binds the dataset ID,
staged-file hashes, source hashes and replay report. Publication starts with
the config so a v3 reader rejects the root. After a crash, `upgrade` checks
each file against its staged or original hash before continuing. Replaying
the same generation rebuilds caches without appending historical events.
Normal repository access requires the journal's active phase and completed work
migration. Previously activated v4 roots require an offline upgrade to acquire
the work checkpoint.
For those roots, offline `upgrade` pins the current configuration under the
writer lock, including any edits since activation. Once the colour step starts,
admission requires its completed record. After replay verification, the upgrader reserves compliant
colors in class order, then assigns replacements in that same order. The
journal records the class ID, original color, replacement and reason for each
change before publishing the staged TOML under the configuration write lock.
An empty change list leaves the verified v4 TOML byte-identical. On restart
the source hash authorizes publication and the target hash acknowledges a
publication that already succeeded. Any other hash requires investigation.
Rehearsal recomputes the changes from the baseline and checks the journal and
resulting configuration, including the historical reviewer-corrections flag.
To roll back, restore the whole stopped datasets root from the verified backup.

The journal stores one operator choice for each ambiguous task and image.
`map` records an individual decision. `map-plan` checks the complete
[approved plan](deployment.md#stage-and-rehearse-a-release) against the sealed report, the selected
layout and any earlier choices under the same offline lock. It publishes
all new decisions in a single journal replacement only after validation.
An interrupted run can repeat the plan in any order. Identical choices
are accepted and conflicting choices leave the journal unchanged.
Historical geometry keeps its recorded representation.

After the color checkpoint and the last required operator mapping, the upgrader
stages one v4 event suffix for each image with legacy work, correction export
decisions, missing-object evidence or accepted prediction provenance. The
journal's `work.images` records the byte length and BLAKE3 digest of each source
log and the digest of the complete destination log. Publication accepts only
those two generations. The destination retains the exact source prefix,
including its final newline convention. Replay rebuilds each affected cache
before the writer publishes `work.complete`. A restart reuses the recorded
suffixes. A completed root keeps the original checkpoint after subsequent work.

The verifier checks that the next migrated work item can be claimed. A legacy
annotation lease may remain after submission. When its migration pass has no
unvisited objects, retains its confirmation and is still submitted, the verifier
checks the Review queue and reviewer role. Unfinished passes still require a
claimable annotation item.

Rehearsal pins the normalized source generation. For an active v4 dataset
without a work checkpoint, the verifier uses the recorded configuration, index,
pre-checkpoint schema and current replay report. The initial work upgrade and
its retries return this sealed source report. The original v4 migration report
stays in the journal even when the index has since changed. If the upgrade also
replaces class colors, the verifier checks the baseline against the recorded
pre-color configuration.
It opens a private reader on the matching baseline copy to compare statistics,
completeness and exports.

A cache written at an event boundary inside a review correction retains the
target inputs observed so far in `correctionBatch`. For new item-queue batches
this includes the target fingerprint computed before the first change. The
receipt consumes these inputs.
New v4 rehearsal digests use the generation-3 encoding of each event prefix.
They omit the generation-4 correction inputs and generation-5 independent
draft attribution. One earlier candidate included draft attribution in its
digest. For an existing journal only, replay also checks that encoding against
the original seal. The entire digest must match one encoding, including every
event prefix and the exact log bytes. Rehearsal checks the source copy against
the same seal. Neither operation rewrites the recorded digest.

Read-only inventory compares older caches against replay
in the corresponding encoding without modifying them. Offline recovery and
activation rebuild older caches from authoritative events, reread them for
equality, and verify the original report before advancing the journal.

The read-only `report` command hashes each raw event log and every successive
replayed state in image ID order. It includes index entries in
`detachedByHash` and histories under `annotations/` outside the index.
The private journal records a future template pin for each ambiguous task/image
pair chosen by the operator. Activation requires every listed pair. The first
edit save on a live fingerprint-proven legacy lease journals its assignment pin
in the same event batch, before the draft. An expired lease cannot save.

Rehearsal verification compares unchanged dataset files, including image bytes,
keybindings, import provenance, scoring history, workspace bindings, command
intents and snapshot members. It also compares sibling private server trees,
including auth, keybindings, ingest jobs, import jobs and drafts, export jobs
and archives, snapshot jobs and retained prelabels. Only the migration's staged
generation, the three versioned artifacts, the pinned work-event suffixes
and live state caches receive special handling. The ordered inspection index is process-local and rebuilds on demand.
Historical geometry remains available. A task needs a revision before it can
open new pinned pose work. Historical partial drafts project absent slots as
unanswered. A new save on a proven lease records supplied absent slots in
the pinned draft and leaves omitted slots unanswered.

See the [maintenance procedure](deployment.md#rehearse-and-admit-a-v4-dataset)
for the copy comparison, writer admission and rollback.

### Import

An editable import draft uses the generation in the private job record as its revision. The matching preflight artifacts contain the normalized request, report and accepted content hash. New plans include the destination ID, display name and resolved class colours in the accepted content hash. Older accepted plans retain their class-ID-derived colours. If those colours fail the current publication rules, revise the mappings and accept a new preflight. A new evaluation replaces the generation even when the content hash stays the same. The common activity list and progress events project these import records. A pending profile selection records which profile should fingerprint the sealed files next. Recovery verifies the old manifest identity and the staged bytes before completing that change. A pending draft links its source and mappings to the evaluation revision so recovery can finish a control write after the artifacts become durable.

A destination edit reserves the new ID, replaces the job record, then releases the old ID. The durable job determines which reservation survives an interruption. Recovery can remove an orphan by its reservation filename even if the write was interrupted.

Startup import recovery can:

- recognize a destination published before the job reached `succeeded`;
- verify and publish a sealed `committing` output;
- rewind interrupted preflight/build/verification to
  `awaiting_decision` when durable artifacts are valid, otherwise `sealed`;
- expire abandoned non-protected work; and
- release reservations not owned by active jobs.

See [Dataset Import](import.md#import-workflow) for the full lifecycle.
Configured terminal-job retention cleanup is not currently scheduled by the
production server.

### Snapshots

Snapshot creation holds the configuration and image-index read locks together
while copying dataset TOML, the index, and the generated schema when present.
The copied index determines which images the snapshot includes. For each image,
the repository takes its event lock and reads the raw log once. It archives
those exact bytes and rebuilds the included `state.json` from them. Each image
has its own capture time, so a later image can include an edit committed after
an earlier image was captured. The snapshot also includes committed import
manifests and source-object records. A rename publishes the completed directory.

Snapshots omit:

- image bytes;
- `.labello-server/auth.json` and all session/authentication state;
- user keybindings; and
- private import/export job and control state.

Snapshot creation jobs persist under `.labello-server/jobs/v1/snapshot/`.
The control binds a dataset, creator and operation digest to one snapshot ID.
Members are synced in the staging directory before the manifest and directory
are published. The publishing phase fences cancellation. Recovery removes a
job's unpublished staging directory and reconciles its terminal state with the
published manifest. A pending cancellation becomes cancelled. A published copy
is completed, and other unfinished jobs become interrupted. Retrying the same
operation returns its control across restarts.

There is no native snapshot restore. Use the full-root procedure in
[Backup And Restore](operations.md#backup-and-restore).

Snapshots include recorded scoring focus history when present. Contribution
scores themselves remain derived. See [Contribution scoring](scoring.md) for
the first-activation, atomic-publication, historical-credit, and recovery rules.

## Repair rules

- Stop the server and preserve the complete root before investigating.
- Determine authority from the table above; do not infer it from file size or
  modification time.
- Rebuild only documented derived artifacts. A `state.json` cache can be
  removed or rebuilt by repository behavior only after the matching event log
  is known valid.
- Never repair authority by copying a nearby dataset's IDs, event entries,
  authentication file, import records, or migration journal.
- Never edit persisted schema numbers to bypass validation.
- Restore authoritative corruption from one consistent backup generation.
- Keep incident logs redacted according to [Operations](operations.md#redaction).

## Contract verification

The current contract is exercised by:

- `crates/labello-domain/src/v2_contract_tests.rs` and
  `v3_import_tests.rs` for wire compatibility and upcasting;
- `crates/labello-storage/src/repository/tests.rs` for event authority,
  stale/missing state rebuild, interrupted artifact migration, snapshot
  contents, and committed import records;
- `crates/labello-storage/src/import/tests.rs` for publication and startup
  recovery; and
- API tests for authorization and safe access to snapshots and import state.

Persistence-format changes must update this reference and [event history](event-history.md) and the smallest fixture
or test that would fail if the stated compatibility or recovery rule regressed.

## Derived preview cache

Encoded previews, including the 256-pixel Thumbnail v1 gallery proxies, are
disposable derived artifacts outside `datasetsRoot` in the
production server. They are not dataset images, image-index entries, import
outputs, events, export/snapshot contents, or authoritative backup contents.
The embedded `ApiState` default uses its private `.labello-server/previews`
subdirectory for tests/in-process composition; production overrides that default
with the configured separate cache root.

A cache key includes dataset repository identity, image ID, original BLAKE3,
source decoder format, fixed versioned profile, resize/orientation/color/alpha
policy, and a build-time digest of the dependency lockfile (covering encoder and
decoder versions). Uploaded names or arbitrary requested dimensions cannot name
cache files. Every read opens the indexed original beneath the dataset root,
rejects symlinks/traversal, and verifies its hash. Removed or changed originals
therefore cannot yield stale cached pixels, even before index reconciliation.
Unreachable entries are evicted under the finite quota.

Each private entry contains a bounded header and checksummed WebP payload.
Publication writes and syncs a private temporary file, renames it, then syncs the
directory. Corrupt or missing entries regenerate. A filesystem lock excludes
another live cache owner. Restart removes recognized interrupted temporary
files, validates the bounded directory inventory, and enforces quotas. Eviction
uses least-recently-read order in a process and oldest publication time after
restart. Unrecognized files are preserved and fail cache initialization.
Cancelling a caller before work starts publishes nothing; after start its bounded
worker retains permits and completes or cleans up atomic publication.

The web client loads the Data Saver v1 preview first and the original only on request.

## Completion and preload projection

The completion projection also tracks live assignments for prospective preload
admission. Actual counts remain separate from reservations. Both derive from
the same replayed image state and are observed together after event publication,
before state-cache publication. Interrupted or failed event publication invalidates
the projection; restart rebuilds it from events. Warm balance checks read in-memory
counts and live reservations without rescanning image states per item. Expiry is filtered
against server time on every read.

`preloadQueueSize` is a defaultable dataset configuration field in supported
version-2 and version-3 representations. Missing values mean two; current storage
reads and writes validate the supported range. Snapshots retain the configured
value. This change adds no assignment or workflow event fields.

## Whole-image progress projection

The repository builds progress in memory from active `imagesByHash` records,
enabled workflow definitions and replayed image histories. Each workflow uses
its registered export evidence predicate. Historical rows in `detachedByHash`
re-enter the denominator only when the index readmits the image. Configuration
publication invalidates the workflow set, index publication reconciles image
membership, and event publication marks the affected image for replay. These
invalidations run at the same publication boundary as the session change feed.
A single reader replaces old image contributions and applies changes received
during the scan before publishing its sample. Restart discards the projection.

## Workflow history index

The process-local review history cache also indexes displayed workflow visits by
user, task, assignment kind and variant. It reads committed `ItemSeen` events and
root visit identities. Reopening retains the original visit's order. The configured
history depth plus the current visit bounds the returned window. Leases remain
ordinary persisted assignments; history does not authorize stale or foreign work.
The index is rebuilt on demand after restart and updated after committed changes.

Legacy terminal review/revision indexing remains for older image assignments.
Neither index is an on-disk authority. Explicit state rebuild refreshes both.

## Export capture and recovery

Export captures replay exact per-image event cuts under the existing image
locks and copies original bytes after releasing those locks. Source event
logs, caches, and configuration are not modified. Fresh configuration and
index digests, root identity, and original-image hashes are checked before
artifact publication. Captured event sequences remain fixed if later source
events are appended.

Private mode-0700 job directories contain `job.json`, staged payloads, and
an unpublished archive. A verified archive is linked without replacement as
`dataset.zip`, synced, and then recorded as succeeded. The blocking worker
holds the shared configuration and image-index read guards from its final
source verification through the no-replace link and directory sync. It does
not wait for the job map between verification and publication. Cancellation
before durable success removes even an already linked archive. Only succeeded jobs
are downloadable; each download verifies size and BLAKE3. A crash before the
durable succeeded status makes the job interrupted on restart and removes
its payload. Completed archives survive restart until retention expiry.
Orphan reservations and expired entries are cleaned before retained capacity
is checked. See [export](export.md) for the artifact contract.

## Daily activity projection

Current-user daily activity replays authoritative per-image event history.
The domain projection counts one submission or final review per image/task/user
within a supplied UTC day. It includes `TaskStateChanged` submission and
no-review annotation completion, final `ReviewRecorded` records, and final
records in `ReviewRevisionCommitted`. It uses event commit timestamps and keeps
historical work counted after later task or review changes.

The storage owner caches one day and one statistics generation per repository,
with all users sharing the same coalesced scan. The scan has at most 32 image
workers, validates replay, and never derives activity from `state.json` or
current task status alone. Existing commit/index/config cache invalidation also
invalidates daily activity; restart recomputes it from events. No new persisted
artifact or schema is introduced. A malformed log fails the request rather than
silently omitting work. Atomic event-log replacement prevents partially appended
reads. A commit concurrent with a scan makes its generation stale for the next
request; the result is a bounded scan, not a global instantaneous snapshot.

## Lease-based presence

Server presence derives from replayed assignment state for indexed images.
Only `Active` annotation and review assignments with an expiry strictly later
than the server time count. Legacy assignments without `expiresAt` use the
existing `updatedAt` plus 30-minute lease duration. Multiple leases for a user
in one dataset reduce to their latest expiry. No presence artifact is persisted.

Repository clones share a presence cache and a single refresh lock. Cold reads
load at most 32 images concurrently. Refreshes reuse compact per-image assignment
facts shared with availability checks, loading only invalidated images. These
facts include workflow status, import eligibility, active assignments, review
revision contexts, and final-review participation. Objects/Overview availability
also retains the replayed image state needed for source matching and review targets,
including annotation versions and prepared prediction geometry. Complete event
logs are not retained. User-specific permissions and eligibility are
still checked, and claims still reload authoritative state under the image lock.
Workflow polling shares the cached visibility-adjusted state. It copies that
state only when the visibility policy changes while an older reader still holds
it; image mutations retain the existing invalidation contract.
At reservation capacity, claims consider only images with an active lease owned
by that user in the selected workflow. They do not prepare or reload unrelated
images under dataset admission. Eligible leases remain reusable. Foreground
claims retain their extra reservation slot. Acquisition retires any excess
unseen fallback reservations and newly disqualified unseen reviews under the
image lock as described in [Assignment](assignment.md). A queue cleanup
request checks the display record under that lock before releasing a lease.
When an item is displayed, history reservation cleanup checks only images in the
user's recorded workflow visits. It still reloads releasable assignments under
the image lock. Workflow departure also scans for unseen prefetch reservations.
Expiry is filtered on every presence read, independent of writes. Presence is a
sampled view, not a transaction snapshot across datasets; reading never renews leases.

Event publication and explicit repair invalidate the affected image facts while
holding the image lock, before publication can rename the event log. Thus
cancellation, directory-sync failure, or a failed state-cache write cannot leave
a stale entry. Concurrent cold readers share the image lock. Configuration changes
recompute availability decisions without discarding unchanged image facts.
Index saves discard removed image entries. Restart reconstructs facts lazily.
A concurrent invalidation prevents a refresh from publishing its aggregate as
current. These process-local caches require the existing single-server ownership.

## Statistics contributions

Statistics retain image-local task/class/provenance/migration totals, contributor
days, and unfinalized scoring awards. A relevant event publication invalidates only
that image's contribution before the event-log rename; an assignment-only event
does not affect statistics. Configuration identity is checked before reuse.
Refreshes combine unchanged contributions with newly computed ones, with at most
32 cold image readers. They do not reread unchanged histories after ordinary
labeling writes. Global scoring order, daily multipliers and focus selection are
applied after combining contributions, preserving cross-image scoring semantics.

The aggregate generation still detects concurrent writes. A request may return
its bounded sample, but a newer generation forces the next refresh. Index changes
remove departed image contributions; explicit repair invalidates its image.
Restart rebuilds from authoritative files. Focus-window selection retains its
historical event-prefix replay at a new boundary; current-user daily activity
retains the separate projection described above for final workflow counts.
The workspace header reads the caller's confirmed items, tier and streak from
the same immutable statistics snapshot as the leaderboard. Sampling this
header can therefore activate a focus interval. Header, summary, ranking and
chart responses create no separate persisted statistics artifacts.

Memory grows with indexed images, configured tasks/classes, active lease contexts,
contributor days and credited label awards. Raw events and annotation-version
geometry are not retained by the statistics projections; the shared workflow
polling projection retains replayed annotation versions. They are not a fixed-memory
capacity guarantee: measure peak RSS with representative histories using the
[synthetic polling workload](verification.md#concurrent-polling-performance)
and reserve room for active requests, previews, imports, exports and inference.
No persisted artifact, schema, polling interval or browser behavior changes.

## Inspector filter metadata

The ordered inspection index is process-local and rebuildable. Its membership
comes exclusively from active image records. It maintains three sort orders,
image aspect ratios from the index, workflow and class summaries, and event
actor/action/time tuples. It retains no annotation geometry. An event commit or repair marks its image dirty before publication.
Configuration and image-index writes invalidate the full order. A reader
coalesces rebuilds, checks for intervening mutations, then publishes a fresh
generation and discards the previous count cache. Each generation holds at
most 128 exact query counts and sparse seek anchors at every 50th match for
up to eight queries. The API separately retains up to 512 compact mark sets
keyed by generation, dataset, workflow, class and image. Every request checks
membership and the generation before returning these previews. The same publication sends a dataset change to
authorized session-stream subscribers. A process restart invalidates cursors.

The repository shares a process-local cache of per-image workflow statuses and
active annotation class IDs. This is a disposable query projection, not an
authoritative artifact. Initial access loads the event-validated image state;
queries and writers share the per-image lock. Event publication invalidates the
image summary before the atomic rename so cancellation, directory-sync failure,
or a failed subsequent state-cache write cannot leave a stale summary. Explicit
state repair also invalidates the summary. Concurrent cold reads coalesce through
the image lock, and a changed image does not invalidate other images.

Image-index saves discard summaries for removed identities. Record/path changes
and configured Pending defaults are composed from current index/configuration
values. Restart rebuilds summaries lazily. No schema, snapshot, import/export
identity, or audit-history change is introduced. Warm filtering still evaluates
lightweight metadata in memory; this does not claim constant-time queries.

## Prelabel hints and accepted annotations

[Model prelabels](prelabels.md) owns the model contract, result publication,
retention, reset, and recovery details. Private generation results are derived
data. Queue preparation captures the predictions and their evidence in `Prepared`
events so displayed work remains reproducible after a reset.
Acceptance holds the prelabel control guard before taking the image transaction
lock; reset and API configuration writes use the same control guard. The normal
lock/reload/validate/append/replay path rejects duplicate or suppressed acceptance.
Accepted prediction provenance lives in immutable annotation origin and remains
in event/state schema 3, snapshots, and offline bundles. Derived hint files,
private signing keys, pause markers, and jobs are excluded from snapshots.

Checked prelabel profiles add optional output tensor name, total class count,
explicit model-to-dataset mappings and model digest to dataset configuration.
Historical positional mappings remain readable without rewriting their meaning.
The private hint index records the successful server provider; historical index
entries without that field default to server CPU. Neither change rewrites events.

## Durable queue work

Schema-3 workflow events preserve source preparation, seen markers, item contexts,
partial object geometry, provisional Overview/reviewer edits, exact confirmations
and review exceptions. All are derived into `state.json` with projection version 5.
The projection preserves completed Objects through Overview edits, excludes
empty proposals from contributions and checks correction batches against the
reviewed task and its derived companions. It tracks independent draft authors
by assignment and retires outstanding cutover reviews on an explicit return
to review. Earlier caches rebuild even if their event sequence matches.
Snapshots and offline bundles retain these fields. See
[workflow events](event-history.md#objects-and-overview-events) for replay semantics.

Prediction jobs project the private prelabel run records into Activity. New explicit
runs retain the requesting user. Older runs and automatic preparation can have
no recorded creator. Paused workflow/model scopes retain their update time and
associated run ID when one exists. Older controls decode absent fields as unknown.
These additions preserve the existing event format and displayed evidence.

Unused prediction files remain private derived data. Seen prediction geometry and
signed evidence are captured in the image's authoritative preparation events, so
reset, expiry or removal of private result files cannot erase displayed work.

Objects/Overview availability reuses these image projections across users and
annotation/review polls. Cold reads use at most 32 workers and do not acquire the
dataset admission lock. Warm polls reread only invalidated images, reapply current
configuration, and reevaluate lease expiry. User/kind results are cached for at
most 30 seconds or until the next lease expires. Event, configuration, repair and
membership invalidations advance the shared generation; a racing scan cannot
publish a reusable result for an obsolete generation. Results remain advisory
samples. Claims and mutations
retain admission serialization and reload the selected image exactly.

## Pose template format

New datasets use the v3 bundle. An upgraded dataset uses the v4 bundle for
configuration, index and new events. Legacy event entries retain their original
bytes and versions. Replay uses the historical schema until the first v4 event
on an image. Snapshots include the configuration, template histories,
schema bundle, active and detached image histories and their replayed states.

In the v4 config, `poseTemplates` keys each template history by task ID.
Its ordered `revisions` contain a template ID and a skeleton layout. Within
that layout each keypoint's `name` is its stable slot ID. The revision digest
is BLAKE3 over the compact Serde JSON encoding of the layout. It covers
keypoint order, required flags, edges and the hidden/absent policies.
`presentation` stores labels, colors and descriptions by slot ID.

A structural edit appends a revision and a mapping between adjacent revision
pins. The mapping names a destination or an explicit drop for every old slot
and lists every added slot. A retired slot ID cannot recur in later revisions. Two old slots cannot claim the same destination.
Presentation edits keep the pin. A candidate history must retain every
previously published revision and mapping as a prefix. A data administrator
can append the layout, adjacent mapping and current presentation through the
task's template configuration resource. The config writer validates and
publishes the new layout and history together under its write lock. Existing
versions and pending drafts retain their captured layouts. The adjacent mapping
records the relationship between the layouts. Opening a lease does not convert
any saved geometry.

A legacy workflow assignment fingerprint can establish the baseline if a
candidate task definition reproduces the recorded fingerprint. The reader
derives the legacy template ID from the task ID and the revision digest from the
proven layout. Without that evidence, preserve the old geometry and order for
read-only display. Conversion needs an explicit mapping.

## Background ingest controls

Each background ingest has a private atomic JSON control at
`.labello-server/jobs/v1/ingest/{uuid}.json`. The namespace versions this
format independently of dataset artifacts. The control binds the creator,
dataset, operation and configured image roots before scheduling. A scan
checkpoints every 32 candidate files and enters a protected phase before
saving the image index. The image index remains the reconciliation authority.
The control retains aggregate counts and bounded details for legacy polling.

Startup restarts queued and scanning jobs from the managed roots, checking the
creator's grant and root configuration again. Rescanning starts at zero since
directory contents can change. Changed root configuration requires starting a
new scan. A pending cancellation becomes cancelled. A process loss during
publication yields an interrupted outcome because the index may already have
been replaced. Starting another scan safely reconciles the current files.
Shutdown closes admission and joins workers. Terminal records expire after
30 days. Listing, admission and startup reclaim expired records. Before resuming workers, startup removes unpublished staged ingest controls and recovers from the committed JSON files. Snapshots
exclude these server-private controls.

## Workspace lease bindings

A tab-scoped assignment has a `tab_` ID and an ordinary v3 assignment event.
Under the image lock the server stores a session-bound workspace verifier and
generation in `.labello/workspaces/<image-id>/<assignment-id>`. A prefetch binding
keeps at most eight exclusion-set digests per lease generation. It retains the first request
and the seven most recently used other requests. A retry matching one of these
returns the same eligible unseen reservation, including after restart. After
eviction, prefetch first reuses eligible unseen work held by the tab. A client
that excludes its acknowledged assignments can therefore retry a lost response
without reserving extra work. With multiple unacknowledged responses, the
specific item returned for an evicted digest may differ. Older, oversized
bindings are trimmed on the next successful prefetch for that lease or cleared
when its lease ends.

Confirmation, skip, release, departure and replacement discard the ended
lease's request digests. Takeover starts the new generation with none. Expiry
is cleaned up when acquisition, departure or a workspace command observes it.
The owner and generation remain available for confirmation receipt retries.
Include this directory with the dataset and private auth state in a stopped-server backup.
Snapshots omit it. Event replay supplies ownership, expiry, completion and visit
history. A binding alone grants no access. If only the opening event committed,
the worker sees read-only work and must explicitly take over. Adopting a legacy
lease writes a new binding before atomically closing and replacing the legacy
lease. A crash before that append leaves an unused binding.

The existing 30-minute assignment expiry fences abandoned writers. A completed
confirmation can replay its receipt for 30 minutes after completion while the session and binding are retained.
During stopped-server maintenance, bindings for absent or expired assignments
can be removed. Retain completed bindings for the 30-minute receipt retry window. Removing an active binding requires explicit takeover on the next write.

Departure first records the closed workspace selection under
`.labello/departed-workspaces/` while holding claim admission. This rejects
requests that arrive after cleanup, including a delayed prefetch. Retrying
departure finishes interrupted releases. Include these markers in the same backup.
Markers older than the 30-day session lifetime can be discarded.

### Annotation command receipts and pose drafts

Annotation and review commands reauthorize the actor and verify the workspace binding before
looking up a receipt. The command event ID binds the dataset, image, task,
assignment, actor and operation ID to a fingerprint of the revision, generation,
workspace verifier and typed intent. Identical retries return the event ID from
the committed log. Reusing the operation ID with different inputs conflicts.
Skip appends the draft and lease release in one image transaction. Confirmation
and the subsequent claim commit independently.

Navigation records its destination visit and command fingerprint in a private
intent under `.labello/command-intents/` before reopening the visit. A matching
destination event proves completion. The intent by itself does not. Preserve
intents with workspace bindings during server backup. Snapshots omit both.
During stopped-server maintenance, intents for terminal source leases can be
removed after the 30-minute retry window.

While v4 writes are gated, partial pose saves use v3 draft events. Positioned
and occluded points retain their coordinates. Unanswered slots are omitted.
A save or Skip which needs to preserve a deliberate absence returns
`requiresUpgradedDataset` before appending any events or releasing the lease.
A completed pose can contain a deliberate absence under the existing final
geometry rules. With the v4 writer active, draft events carry the pinned slot
array described in [event history](event-history.md#v4-pose-events).


A review approval places the operation receipt on the item confirmation. A
correction places it on the submitted correction event and gives companion
events distinct IDs. Both use the existing review transaction and event kinds.
The server reads the committed event cut to report the required next pass on
retry. An inspection return's feedback entries derive from its recorded task
list, actor, timestamp and reason.

## Conversion jobs

The server stores conversion controls in
`.labello-server/jobs/v1/conversion/<job-id>.json` and immutable admission
manifests in its `manifests/` subdirectory. A manifest records task definitions,
the template, each image's guide versions and reserved IDs, and the audit identity
and timestamp for each image event. The control is published after the manifest.
A manifest without a control has no admitted work.

The worker stages the destination, commits each image under its image lock,
then enables the destination. Recovery checks a committed selection before
advancing a lagging cursor. Repeating a start operation returns its job. A new
operation can resume a canceled conversion using its original manifest.
Server-private controls require a full-root backup. Snapshots contain the
committed selection and dispositions at each included image's event cut.
The v4 inventory counts images with conversion provenance and includes that
provenance in the prefix replay digest.
