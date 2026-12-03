# Dataset import

Labello imports an externally annotated YOLO or COCO source by converting it
into a new native dataset. Import never merges into, replaces, or restores an
existing dataset. The source is sealed and preflighted before Labello builds
event logs, rebuilds state caches from those events, verifies the staged
dataset, and publishes it atomically.

This document describes current behavior and code ownership. See
[configuration](configuration.md) for every setting and limit, and
[operations](operations.md#dataset-import) for logging, recovery, monitoring,
and redaction requirements.

## Availability and access

Dataset import is disabled unless the server has an enabled `[import]`
configuration. At startup, Labello probes the filesystem for secure
beneath-open behavior, file and directory synchronization, and atomic
no-replace publication. Import remains unavailable when those guarantees are
missing; there is no best-effort publication fallback.

Only bootstrap administrators can create imports. An import job belongs to its
creator, and server import roots are advertised only when that administrator is
allowed to use them. The configured filesystem path is never exposed through
the API. After publication, the importer receives the same initial dataset
roles as a bootstrap administrator who creates a dataset normally.

## Supported profiles

The profile is explicit and versioned. Labello does not expose an ambiguous
generic "YOLO" or "COCO" option.

| Profile | Accepted source | Native geometry |
| --- | --- | --- |
| `ultralytics_yolo_detect_v1` | Ultralytics dataset YAML, local images, and five-column training labels | Bounding boxes |
| `ultralytics_yolo_pose_v1` | Ultralytics dataset YAML, local images, and pose training labels | Source boxes and skeletons |
| `coco_instances_gt_v1` | COCO ground-truth instances JSON and local images | Bounding boxes |
| `coco_keypoints_gt_v1` | COCO ground-truth keypoints JSON and local images | Source boxes and skeletons |

Import is for ground truth. Detectable prediction or result shapes are
rejected, and the administrator must attest to ground-truth status,
exhaustiveness, coverage scope, and provenance. Labello never follows COCO
image URLs, executes an Ultralytics `download` directive, or fetches remote
content.

COCO keypoint imports can pair an instances descriptor with a keypoints
descriptor when both use the same release, split, and pairing group. The
descriptor kinds and pairing are retained in the committed manifest.

## Source transports

Server-directory import is preferred for large sources. Operators configure
safe source roots outside `datasetsRoot`; administrators browse them by opaque
root ID and relative path. The server copies the selected source into private
staging before sealing it.

The server-root picker lists immediate directories under a granted root. It
opens the directory beneath the root handle pinned at startup and skips symlink
entries. The staged-source picker reads the owner's job index while the job is
registering, uploading, sealed or awaiting a decision. It lists completed files
and directories containing matches. Descriptor mode filters YAML for YOLO or
JSON for COCO. The panel can supply its selected profile before saving a draft.
Image mode lists supported image files as representatives for an image root.
Both pickers return paths relative to their source and up to 200 entries per
page. Use the returned offset for the same directory and filter. Restart at
zero when either changes, after an upload, or when refreshing a live root.
Offsets refer to the current listing. Staged file IDs remain stable across a
server restart.

Browser-folder import registers each relative path, size, and BLAKE3 digest,
then uploads bounded, idempotent chunks. For a registered zero-byte file, send
one empty chunk at offset zero with the BLAKE3 digest of empty input. Completion
requires the registered file digest to match and returns an accepted offset of
zero. Nonempty files require nonempty chunks. Browser upload is resumable within the advertised
limits, but the user must select the folder again after reload when the browser
does not retain a directory handle. On reselection the browser hashes each file again.
An exact path, size, and digest match resumes at the recorded offset. Only new
paths consume additional file and byte capacity. A conflicting registration
rejects the entire batch.

Both transports enforce portable relative paths and reject traversal,
collisions, symlinks, unsafe file types, source mutation, and configured byte,
file, depth, and resource ceilings. Archive and URL transports are not
supported.

## Editable import drafts

The import job API can start uploading before the administrator chooses the final profile. Descriptor inspection reads staged bytes. A YOLO mapping supplies split names and its keypoint shape distinguishes pose from detection. COCO inspection looks for ground-truth arrays and category keypoints. The first dry run seals the source. Changing profiles on a later revision rechecks the same file manifest and invalidates the old mappings.

When reopening an import, the web client waits for its saved draft before showing editable settings. If the draft is absent, the client verifies that the current account owns a queued import before it opens a fresh form. A failed restore offers a retry and keeps submission unavailable. Closing the panel allows an in-flight server request to finish and stops further checks and publication attempts from that panel. Changing the signed-in creator or losing create permission closes both the new-dataset form and any open import controls. A different creator opening the same job URL starts with their own authorized reads.

A draft destination edit keeps the registered upload and pins the current revision. The server reserves the new ID before switching the job and releasing the old ID. A collision preserves the existing draft. The summary counts source objects before policy skips, including COCO crowds and duplicate YOLO rows. Skipped objects have no published annotation. The clipped count includes clipped keypoint envelopes. Edited class colours must pass the class-colour rule against the other selected classes.

Each successful dry run records a new revision, including when the content hash matches the previous run. Source category mappings, keypoint mappings and task definitions go through the same parser and builder used at publication. A dataset-level choice of final ground truth requires exhaustive-label attestation. A class override changes the workflow for its mapped tasks. Generated classes receive the shared default colours in source-category order. Explicit mapping colours carry through to the dataset.

The common job list exposes the creator's imports and their last durable progress. Browser registration and status requests accept 256 files per batch. Clients resume using the offset returned for the selected file identity. Commit requires both the accepted hash and the revision returned by the dry run.

## Import workflow

1. The client loads capabilities, enabled profiles, transports, authorized
   server roots, parser versions, and public limits.
2. The administrator chooses a new destination ID and name, an explicit
   profile, a source, and ground-truth attestations.
3. Labello reserves the destination and creates a durable import job. Browser
   files are registered and uploaded; a server directory is copied into
   private staging.
4. Sealing verifies file metadata and hashes, creates an immutable source
   generation, and records its fingerprint.
5. Preflight parses the selected descriptors, validates image bytes and source
   semantics, and produces aggregate findings plus bounded diagnostics.
   It generates each canonical image’s initialization event and replays its
   state in memory. Generated tasks, annotations per image, and serialized
   event and state sizes must fit their limits before a draft receives an
   accepted hash. One pose object can contribute both a box and a skeleton.
6. The administrator maps source categories, geometry, tasks, skeletons,
   coverage, and compatibility policies. Any request-affecting edit
   invalidates the previously accepted plan. A failed destination edit keeps
   the previous destination reserved and releases the proposed destination.
7. Commit builds a complete native dataset in staging, verifies that caches
   replay exactly from event logs, and publishes with an atomic no-replace
   rename.
8. The client can recover and continue an owned job after reload. Server
   startup reconciles durable jobs, publication state, and reservations.

The normal successful path moves forward:

```text
registering -> uploading -> sealed -> preflighting -> awaiting_decision
awaiting_decision -> building -> verifying -> committing -> succeeded
```

The lifecycle is deliberately not monotonic across retries and process
recovery:

```text
preflighting --preflight failure--> sealed
preflighting --recovery with valid artifacts--> awaiting_decision
preflighting --recovery without valid artifacts--> sealed
building | verifying --recovery with valid artifacts--> awaiting_decision
building | verifying --recovery without valid artifacts--> sealed
committing --recovery of sealed output--> succeeded
building | verifying --recovery after publication--> succeeded
build failure before publication--> failed
any retained state except committing or succeeded --cancel request--> cancelled
inactive non-protected work --startup expiration--> expired, then removed
retained terminal or inactive work --retention cleanup--> expired, then removed
```

Recovery rewinds only to a durable checkpoint. `awaiting_decision` requires a
current persisted plan and normalized import artifacts; otherwise recovery
returns to the sealed source. Output from an interrupted build or verification
is discarded before retry. A committing job is never cancelled or expired:
startup verifies and publishes its sealed output, or recognizes the already
published destination. A failed job can be cancelled to release and remove its
remaining workspace.

Retention cleanup is implemented by the storage service but is not currently
scheduled by the production server. Startup independently expires abandoned
non-terminal jobs outside the protected build, verification, and commit
phases. See [Operations](operations.md#dataset-import) for the current
operational limitation.

If the server cannot traverse a selected source directory, creation returns 422
with a bounded message and cancels the import. After correcting the source,
the owner can create a new import with the same destination.

A retryable operation can resume only while the sealed source and accepted
plan still match.

The import owner can page through the current plan's diagnostic occurrences
with `GET /imports/{import_id}/diagnostics`. Filter by code or severity and
pass the returned `nextCursor` with the same filters. An occurrence keeps its
ID across pages and filters of the same plan. Source references are relative
and appear only for retained examples. Summary text omits parser input and
source locations. Restart at the first page after changing the filters or
replacing the plan in a dry run.

## Mapping and workflow semantics

Source categories map to Labello classes and task definitions. Direct source
geometry is preserved with immutable provenance. Derived geometry, such as a
keypoint envelope, clipped geometry, or a box-relative skeleton template, is
marked as derived and cannot silently become authoritative ground truth.

Each image-task pair receives replayable import coverage:

- `complete` means the selected source establishes a complete label set.
- `verified_empty` means the source establishes that no selected object is
  present.
- `incomplete` remains eligible for future human annotation.
- `excluded` is outside assignment and completion calculations until it is
  explicitly included.

Compatibility policies are explicit and acknowledged. They govern cases such
as missing YOLO labels, duplicate rows, COCO crowds, out-of-bounds geometry,
cross-split duplicate images, and missing pose keypoint names. Strict blocking
behavior is the default.

All-zero YOLO pose rows retain their boxes and make skeleton coverage
incomplete by default. The explicit `yoloZeroKeypoints = preserve_absent`
policy instead retains each pose with absent keypoints and requires the
`yolo_absent_pose_preserved` acknowledgement. This is suitable for the
explicit all-absent objects in [Labello exports](export.md). It does not
change COCO zero-keypoint coverage or make derived geometry authoritative.
Older policy records without this field keep the incomplete default.

Parser version `labello-storage-import-v3` includes this policy. Verified
sealed sources from parser versions v1 and v2 are resealed with the current
fingerprint before planning; source mutations still fail validation. This
parser revision is separate from persisted dataset schema version 3.

Box-to-skeleton conversion can create a [guided manual migration](migration.md).
Imported boxes remain guides; every target requires a human skeleton or audited
exclusion and a full-image confirmation. Template policies create derived pending
seeds. Discovered skeletons receive linked guide-task boxes, with separate review
and explicit reconciliation after independent box edits.

## Persistence and recovery

Import-generated events encode provenance, coverage, grouping, and workflow
initialization. Every cache must match replay before publication. Published
datasets retain `.labello/imports/<import-id>/manifest.json` and
`source-objects.jsonl`. Images remain ordinary dataset files; snapshots omit them.
Raw source retention follows configuration. Private jobs, reservations, source
indexes, upload state, and API controls live below `.labello-server/imports`.
[Persistence](persistence.md) defines their authority; [operations](operations.md#dataset-import)
covers startup recovery and unscheduled terminal-job cleanup.

Replacing a job record, its file registration/progress index, or its API job
control invalidates the owner's import reads. A job-control replacement can
already be visible when syncing its parent directory fails. Storage still
sends the notice in that case, and the write returns the sync error. Request
idempotency records are private replay state.

A completed import in activity can reopen the dataset created by that job.
The link requires a matching published destination and a current dataset role.
It remains available after restart under the same conditions. A job that has
not published successfully has no dataset link.

## Code ownership

Import representations remain separate across domain, storage, wire, API, and
UI boundaries. Each representation either persists an invariant, crosses a
transport boundary, or supports an editable draft.

| Layer | Responsibility | Primary location |
| --- | --- | --- |
| Domain | Persisted manifests, provenance, coverage, geometry policy, and replayable initialization | `crates/labello-domain/src/import.rs`, `crates/labello-domain/src/state/{replay,annotation_replay}.rs` |
| Storage capability | Availability, profiles, limits, and filesystem guarantees | `crates/labello-storage/src/import/types/capabilities.rs` |
| Storage source | Browser upload, server-root traversal, sealing, and path validation | `crates/labello-storage/src/import/source/` |
| Storage parsing and planning | YOLO/COCO parsing, normalized IR, diagnostics, mappings, and deterministic IDs | `crates/labello-storage/src/import/formats/`, `crates/labello-storage/src/import/ir.rs`, `crates/labello-storage/src/import/planning.rs` |
| Storage publication | Dataset build, verification, no-replace publication, recovery, and durable jobs | `crates/labello-storage/src/import/builder/`, `crates/labello-storage/src/import/publication.rs`, `crates/labello-storage/src/import/recovery.rs` |
| API | Authentication, bootstrap-admin authorization, idempotency, safe errors, control records, and DTO adaptation | `crates/labello-api/src/handlers/imports/` |
| Client | Stable wire enums, requests, responses, and the closed `LabelloApi` capability | `crates/labello-client/src/import.rs` |
| UI | Editable drafts, local guidance, request ownership, recovery, polling, upload, and stage rendering | `crates/labello-ui/src/import_flow/`, `crates/labello-ui/src/live/` |

`ImportService` is the storage facade. The API does not read job files or
construct persisted events directly. The UI does not infer durable lifecycle
from the current screen or treat browser persistence as authoritative.

Validation follows the same boundaries:

- The UI provides immediate guidance derivable from the editable draft.
- The API validates authenticated identity, request shape, current-plan
  binding, idempotency, and safe error exposure.
- Storage validates source bytes, parser and resource limits, image decoding,
  mapping compatibility, output replay, and publication invariants.
- Domain validation owns persisted geometry, manifests, events, and replay.

Adapters stay explicit and exhaustive for profiles, transports, lifecycle
states, geometry policies, workflow intent, diagnostics, and persisted
provenance. Adding a variant should create compiler-visible review points at
each real boundary rather than rely on a boundary-erasing shared model.

## Operational boundaries

The server enforces configured limits for concurrent work, source and staged
bytes, file counts and sizes, image decoding, descriptors, annotations,
coverage entries, parser depth, diagnostics, and generated files. The client
capability response exposes the limits needed for early UI feedback; storage
remains authoritative. See [Dataset Import configuration](configuration.md#dataset-import)
for the current defaults.

Supported format does not imply official-COCO-scale operational
qualification. The current release deliberately caps selected images and
other resources, and the repository still assumes one server process per
datasets root. Normal indexing, assignment, statistics, and snapshot paths
require a separate performance gate before any official-scale claim.

Import does not currently support merging into an existing dataset, native
snapshot restore, prediction or prelabel import, segmentation, remote sources,
archives or multi-process filesystem coordination. Separate [dataset export](export.md)
supports the documented detection and pose round trips.

Direct pose mappings require the source and destination to agree on slot names
and order. When preflight rejects a direct layout mapping, its
`pose_layout_incompatible` diagnostic includes bounded source-object examples
for the affected rows. The import creates new dataset identities. External
keypoint positions alone cannot establish a historical Labello template pin.

To convert a box task already present in an activated v4 dataset, use the
[conversion job](migration.md#convert-an-existing-box-task). An existing
imported guide set keeps its original groups, reserved IDs and dispositions.
