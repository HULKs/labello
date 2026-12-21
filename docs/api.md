# HTTP API contract

The API is the unversioned contract between the Svelte client and the Axum
server. The generated OpenAPI document describes the bundled client's JSON
operations. Operator and binary routes also appear in the tables below.

The retired operations are recorded in the [absence-test inventory](../crates/labello-api/retired-operations.txt).
The server returns 404 for an absent path and 405 for an unsupported method
on a retained path. Export attachments use GET and global shortcuts use
`/keybindings`.

## Representation sources

- `crates/labello-contract/src/` defines workspace commands, projections, jobs and session resources.
- `crates/labello-wire/src/` defines transport types for administration, media, import, export and repair.
- `crates/labello-domain/src/` defines persisted workflow events and versioned artifact readers.

`SessionInfo` and `DatasetSummary` for `GET /me`, `POST /auth/local-admin` and
`GET /datasets` are wire types in `crates/labello-contract/src/session.rs`, with
the same JSON as before; `adjudicator` is reported as a retired role.

Type names in the route tables refer to those definitions. JSON uses each
type's Serde contract; callers must not infer field names from Rust identifiers.
Binary image/preview and snapshot-file responses are identified explicitly.

## Authentication, authorization, and CSRF

The browser authenticates with the HttpOnly session cookie created by local
development login or GitHub OAuth. `Session` below means a valid cookie.

Dataset access is role-based:

- **Any role:** at least one role in the dataset.
- **Data admin:** the dataset's `data_admin` role.
- **Assigned actor:** the authenticated user owns the exact live assignment;
  its kind requires annotator or reviewer authority.
- **Bootstrap admin:** a server-configured bootstrap administrator. Import
  additionally limits job access to the creating owner and filters server roots
  by configured owner.

All unsafe methods (`POST`, `PUT`, `PATCH`, and `DELETE`) pass CSRF middleware.
When a session cookie is present, the request must have exactly one `x-csrf-token` matching the session.
A cookie for an ended session fails with `sessionExpired` before the token is checked; a
wrong or missing token fails with `csrfFailure` and leaves the session active. Both are 401,
so a client must not treat a rejected `POST /logout` as a sign-out: it reads `GET /me`
(which also returns the current token) before deciding.
A supplied `Origin` must match the configured allowlist; native clients may omit it. `/auth/local-admin` is the
middleware exception, but independently requires an allowed `Origin`. OAuth
state and its flow cookie are validated at the callback. The flow cookie is
created and expired at the parent path of the validated public OAuth callback
URI, including any proxy prefix. See
[callback configuration](configuration.md#github-oauth) for the accepted path
syntax. Internal authentication route paths remain unchanged.

CORS allows only configured origins, credentials, the implemented HTTP method
set, and these non-simple request headers: `content-type`, `x-csrf-token`,
`idempotency-key`, `upload-offset`, `upload-length`, `digest`, and `if-none-match`. The browser can read the returned ETag.

## Common limits and responses

The default body limit is 128 MiB. Import control JSON is limited to 1 MiB,
browser file registration JSON to 8 MiB, and an import chunk to the advertised
`uploadChunkBytes` limit. These nested limits replace the default for their
routes.

Every response carries `x-request-id`. A supplied ID is retained only when it is
a single, nonempty value of at most 128 ASCII letters, digits, hyphens or
underscores. Missing or invalid IDs are replaced with a generated UUID before
logging and response propagation. Successful JSON responses use the status
selected by the handler, normally 200. Logout returns 204. OAuth endpoints
redirect. Binary endpoints return their media type instead of JSON.

For [documented operations](../crates/labello-api/openapi.json), errors include
a stable `code`, a safe `message`, `fieldErrors` and the response header's
`requestId`. Each field error supplies a code, path and parameters. Unknown
paths and unsupported methods use this envelope too. A 405 retains `Allow`;
HEAD responses have no body.

The API registration module owns the 404 fallback and the 405 method handler.
Configuration supplies services, request limits and middleware after the route
table is fixed. Credentialed CORS preflight can answer OPTIONS for a registered
path and requested method. Unknown paths return 404, including OPTIONS.
Unsupported methods on known paths return 405 before CORS or CSRF can intercept
them. The server serves this same application in every configuration.

Handlers on the [legacy method/path list](../crates/labello-api/legacy-operations.txt)
may return the existing error shape until each operation migrates:

```json
{"error":"safe public message"}
```

The stable status mapping is:

| Status | Meaning |
| ---: | --- |
| 400 | Malformed request, invalid ID/path/assignment, or domain validation failure mapped as bad input |
| 401 | Missing/invalid session, CSRF/origin failure, dataset-role denial, create-dataset bootstrap denial, or identity mismatch |
| 403 | Authenticated actor lacks bootstrap-administrator authority for import |
| 404 | Route-owned resource or storage artifact was not found |
| 409 | Existing destination, state/assignment conflict, unavailable import capability, or keybinding conflict |
| 413 | Request exceeds the applicable body or storage limit |
| 422 | Structurally valid import input cannot be processed |
| 500 | Internal, unexpected storage, upstream HTTP, or serialization failure |

Internal failures return `internal server error`; diagnostics remain in
redacted logs. Clients must display the `x-request-id`, not raw internal state.

## Session and dataset routes

| Method and path | Access | Input → output |
| --- | --- | --- |
| `GET /stats` | Session; each included dataset requires any role | No input → `DatasetStatistics[]`, each with dataset identity/name, task/class definitions, imbalance configuration, and unchanged `DatasetStats`; `Cache-Control: no-store` |
| `GET /keybindings` | Session, own account | No input → global `KeybindingSet`, defaults when not saved; `Cache-Control: no-store` |
| `PUT /keybindings` | Session, same user; CSRF | `KeybindingSet` → normalized global `KeybindingSet` |
| `GET /datasets/{dataset_id}/tasks/{task_id}/tutorial-images/{index}` | Any dataset role | Zero-based example index → PNG, JPEG or WebP with `private, no-store` and `nosniff`. An unavailable example returns 404 individually. |
| `GET /presence` | Session, member datasets | No input → active lease holders, optional GitHub logins/account IDs, and their dataset IDs/names; `ServerPresence`, `Cache-Control: no-store` |
| `GET /health` | Public | No input → `{"ok":true,"service":"labello"}` |
| `GET /capabilities` | Public | Build-time kind and conversion manifest with editor payload revisions, JSON Schemas and adapter availability |
| `GET /build-information` | Public, no session or CSRF token | No input → compiled artifact `releaseTag` and `sourceCommit`, independently of readiness; `Cache-Control: no-store` |
| `GET /deployment/readiness` | Public; production API is loopback-bound | Optional `X-Labello-Dataset-Inventory` digest → bounded release identity, schema version, dataset inventory readability and match, and authentication-store load state; HTTP 503 when a probe fails |
| `GET /auth/options` | Public | No input → `AuthOptions` |
| `POST /auth/local-admin` | Public, allowed origin, feature enabled | No body → `SessionInfo` plus session cookie |
| `GET /auth/github/login` | Public, OAuth enabled | `OAuthLoginRequest` query → temporary provider redirect plus flow cookie |
| `GET /auth/github/callback` | Public, valid OAuth state/flow cookie | `OAuthCallbackRequest` query → configured browser redirect plus session cookie |
| `GET /me` | Session | No input → `SessionInfo`, `Cache-Control: no-store`. Without a cookie it answers 401 `unauthenticated`; a cookie for an ended or unknown session answers 401 `sessionExpired` |
| `POST /logout` | Session optional; CSRF when cookie present | No body needed (4 KiB limit) → 204 plus expired session cookie |
| `GET /datasets` | Session | No input → `DatasetSummary[]` filtered to accessible datasets; bootstrap administrators also see datasets where they hold no role, with empty `roles` |
| `GET /datasets/{dataset_id}/queue-diagnostics` | Data admin | No input → `QueueDiagnostics`, aggregate completion, review capacity and queue activity for the saved settings. Private, no-store. |
| `GET /datasets/{dataset_id}/configuration` | Data admin | Editable configuration and membership, including opaque `expectedRevision` |
| `PUT /datasets/{dataset_id}/configuration` | Data admin, CSRF | Complete staged configuration and membership with `expectedRevision` → committed configuration. A stale save returns 409 with field differences in the standard envelope. |
| `GET /datasets/{dataset_id}/schema-preview` | Source data admin | Portable classes and tasks plus `sourceRevision` |
| `POST /dataset-schema-copies` | Bootstrap admin and source data admin, CSRF | Destination `datasetId`, `name`, `adminUserId`, `sourceDatasetId`, and `sourceRevision` → new dataset ID. Stale preview returns 409 with field code `sourceChanged`. |
| `POST /datasets` | Bootstrap admin | `CreateDatasetRequest` → `DatasetMetadata` |
| `GET /datasets/{dataset_id}` | Any role | No input → role-sanitized `DatasetMetadata` |
| `GET /datasets/{dataset_id}/users` | Data admin | No input → `DatasetUser[]` |
| `PUT /datasets/{dataset_id}/roles` | Data admin | `SetDatasetRolesRequest` → `DatasetUser` |
| `GET /datasets/{dataset_id}/admin` | Data admin | No input → full configuration with `expectedRevision` |
| `PUT /datasets/{dataset_id}/admin` | Data admin | Full form with opening `expectedRevision` → committed form with fresh revision. A stale form returns 409. |
| `POST /datasets/{dataset_id}/ingest-jobs` | Data admin | No body → `IngestJob` |
| `GET /datasets/{dataset_id}/ingest-jobs/{job_id}` | Data admin | No input → `IngestJob` for the same dataset |
| `POST /datasets/{dataset_id}/uploads` | Data admin | `multipart/form-data`, `root` and `ingest` query → `IngestReport` |
| `GET /datasets/{dataset_id}/snapshots` | Data admin | No input → `DatasetSnapshot[]` |
| `POST /datasets/{dataset_id}/snapshots` | Data admin | No body → `DatasetSnapshot` |
| `GET /datasets/{dataset_id}/snapshots/{snapshot_id}/files/{*file_path}` | Data admin | No input → attachment bytes listed by the snapshot manifest |
| `GET /datasets/{dataset_id}/images` | Any role | `ImageExplorerQuery` → `ImageExplorerPage` |
| `GET /datasets/{dataset_id}/stats` | Any role | No input → `DatasetStats` |
| `GET /datasets/{dataset_id}/stats/me` | Any role | No user selector → `CurrentUserActivity` for the authenticated account and server UTC day; `Cache-Control: no-store` |
| `POST /datasets/{dataset_id}/prelabel-model-check` | Data admin | Unsaved `{ location }` managed filename → `PrelabelModelInspection`; control JSON limited to 4 KiB; no inference image, configuration save, or hint mutation |
| `GET /datasets/{dataset_id}/prelabel-management` | Data admin | No input → `PrelabelAdminState` |
| `POST /datasets/{dataset_id}/prelabel-management` | Data admin | Preflight/start/cancel/retry/reset/resume command → `PrelabelAdminState` |

`KeybindingSet.bindings` contains the primary chord for every active action.
`panDragModifier` selects the modifier used with primary-button drag to pan and
defaults to `control`. Middle-button drag is always available. Older requests
that omit `panDragModifier` remain valid and receive the default during
deserialization.

`GET /stats` enumerates managed datasets and applies the same role check as the
individual statistics route. Bootstrap-admin status alone grants no statistics
access. It returns a complete authorized set or an error; unreadable dataset
configuration or statistics cannot silently reduce the total. This is a sequential
read of dataset projections, not a transactionally synchronized server snapshot.
The client aggregates additive totals and UTC contributor days by stable user ID.
Task/class breakdowns, assignment balance, daily scoring multipliers and focus
remain dataset-scoped. Images present in two datasets count in both.

Shortcut preferences are account-wide. The first read returns defaults when the
account has no saved bindings. The one-way artifact migrator can still read
historical per-dataset files.

Optional `DatasetStats.contributors` maps user IDs to `displayName`, optional
`githubUserId` for avatars, and chronological UTC `history` rows containing
`day`, `labeled`, `reviewed`, `accepted`, and `rejected`. An empty map means no
activity; an absent field means contributor statistics are unavailable.

`DatasetStats.scoringVersion = 1` advertises contribution scoring. Each history
row adds a defaultable `score` object: `labels` is a count, and `labeling`,
`reviewing`, `deductions`, and `corrections` are integer hundredths of a point.
Net points are labeling + reviewing + corrections - deductions. The optional
`scoringFocus` contains `startsAt`, `endsAt`, and a nullable winning `taskId`.
Its `ruleVersion` identifies backlog selection (1), pooled marginal yield (2)
or pass-specific yield (3). Rules 1 and 2 apply `boostPercent` (25) across
the winning task. A rule-3 winner includes `pass` (`objects` or `overview`).
Only that pass earns the bonus, including a one-time 2.5 points when a
focused first Overview submits without newly credited labels. The focus
expires at `endsAt`. Missing scoring support is distinct
from zero points. Policy and historical credit are defined in
[Contribution scoring](scoring.md). These fields use the existing authenticated,
dataset-authorized statistics endpoint.

Counts derive from existing events: labeling counts completed Objects and Overview
items per person, image and task. A whole skeleton is one item. Legacy image/task
submissions occupy the Overview slot, so compatibility events and later receipts
cannot double count them. Item reviews count once per person, image, task and
item; legacy reviews retain distinct-decision counting. Partial saves, Skip,
retries and unchanged history reconfirmations add no credit. Accepted/rejected
counts belong to the reviewed human work. Corrections count as rejections; imports and automatic
work earn no human credit. Activity uses the submission/review date; revised
decisions count on commit and retain earlier activity. Clients
calculate periods, ranks, and acceptance percentages. Existing response fields,
authorization, and persisted formats remain unchanged.

The legacy leaderboard derives streaks from contributor history. The workspace header uses the server-sampled personal read.

Role mutation retains bootstrap-administrator protections implemented by the
handler; a data administrator cannot use this route to bypass those rules.

`DatasetMetadata.imbalance` and `UpdateDatasetConfigRequest.imbalance` use the
direct `maxDifference` representation documented in
[Server configuration](configuration.md#dataset-assignment-balance). The
administration update route rejects ratio and tagged-policy shapes. Assignment
statistics include the current annotation and review counts and empty legacy blocked-task sets.

`DatasetMetadata.preloadQueueSize` and the administration update field of the
same name are integers from 1 through 200. Missing values default to two. The
existing DataAdmin authorization applies; invalid ranges return 400.

Configuration validation returns indexed form paths such as
`labelClasses[0].color` and `tasks[0].classIds[0]`. Class colors use
`#RRGGBB` and follow the [dataset palette rules](configuration.md#dataset-class-colors).
Each failing rule returns a `classColor.*` code. Errors include a `nearest` replacement when the grid has a compliant candidate. Otherwise the response includes `classColor.paletteCapacity` and omits `nearest`.
A `classColor.tooSimilar` error also names the conflicting peer in `classId`. The optional `maxPendingOverviews` decimal string accepts 1
through 100000 inclusive. For queue settings, an integer outside the field's
range returns `outOfRange`, including negative and oversized integers.
Numeric configuration range errors carry inclusive decimal-string `min` and
`max` parameters at the indexed field path. This includes visibility and output
thresholds (0 through 1), YOLO input size (32 through 1280), class count
(1 through 1000), and model class indices (0 through class count minus one).
An integer field requires an integer literal within its bounds. Non-numeric
inputs return `invalidValue`.

### Creating a dataset from an existing schema

The generated `createDataset` operation guarantees `datasetId` in the
response. Existing callers continue to receive the full dataset metadata.
`POST /datasets` creates an empty schema by default. When supplying
`schemaSourceDatasetId`, include the matching `sourceRevision`. The dedicated
copy endpoint uses the same revision check. To preview and copy a schema, use
`GET /datasets/{dataset_id}/schema-preview` and submit its `sourceRevision`
to `POST /dataset-schema-copies`. The server checks source DataAdmin access
and holds the source revision through destination initialization.

The copy preserves class and task IDs, names, class relationships, workflow
settings, instructions text, and skeleton definitions. Manual box-guide migration
configuration is cleared so copied skeleton tasks support ordinary annotation
and their configured review flow without imported guide boxes or target sets.
Tutorial example-image references and prelabel bindings are also cleared. Images,
annotation/workflow history, source roles, ingestion paths, prelabel model
configuration, and dataset balance settings are not copied. The destination
keeps normal fresh-dataset identity, defaults, and initial administrator roles.
The source and destination are independent after creation.

## Public build information

`GET /capabilities` describes the compiled adapters. Dataset configuration, roles
and leases determine whether an operation is available for a particular task.
Match an editor by both kind ID and payload revision. Preserve the display name
and show a read-only listing for an unfamiliar ID or revision. Config schemas
describe kind-specific settings. Draft and final geometry use the same JSON
shape in revision 1. Their validators distinguish a partial pose from a complete
ordered set of slots. Schema revisions are independent of persisted dataset versions.

Each kind declares its completion unit. Its `adapters.review` slot carries the
review target when available or an unsupported reason. For box-to-skeleton
conversion, `frozenSelection` selects objects in the mapped category with a
direct box at import. Later boxes, including discovery companions, stay outside
that set. The separate `sequence` policy orders the selected guides.

`GET /build-information` returns only `releaseTag` and `sourceCommit`. Each is
nullable: absent or invalid compiled metadata is `null`, never the shared Cargo
package version. Tags contain at most 64 ASCII letters, digits, dots, underscores,
plus signs or hyphens; commits contain exactly 40 or 64 hexadecimal characters.
The reserved tag `development` represents missing release metadata and is exposed
as `null`. The response is under 200 bytes, performs no persistence or
authentication probe, and remains HTTP 200 when `/deployment/readiness` returns
503. Existing credentialed CORS rules also apply to this public route.

The web client requires both fields and accepts a string or `null` for each.
The shell checks the build on startup, at five-minute intervals and on window
focus when stale. The response must not expose readiness, configuration,
authentication state, paths or other server details.

## Server presence

Authenticated `GET /presence` returns `ServerPresence` with `Cache-Control:
no-store`. Each `PresentUser` contains a stable internal `userId`, optional
`githubLogin` and `githubUserId` from the stored account, and the IDs/names of
datasets where that user holds an unexpired active annotation or review lease.
`githubUserId` is optional public avatar metadata; clients must not derive it
from the internal ID. The header displays GitHub profile photos, with initials
while photos are missing, loading or unavailable. Details use `@githubLogin`
when nonempty, otherwise `userId`; display names do not override GitHub handles.
Older responses without these optional fields retain the same ID detail fallback
and show initials instead of a photo.
Migration uses those same assignment kinds. The requesting user is included
under the same lease rules, even when they are the only active user. Users are
deduplicated and sorted by internal ID, with datasets sorted by ID. Presentation
metadata never changes identity or assignment ownership.

The server checks the viewer’s current membership before reading each dataset’s
lease holders. A signed-in viewer without grants receives an empty list.
A `datasetChanged` stream event invalidates presence. A removed member receives
a `resync` without the dataset ID and refetches their authorized reads.
On session replacement or logout the old stream closes. Sibling tabs can read
`GET /me` after a session-change broadcast to obtain the current account and CSRF token.

Presence reads never claim, renew or release leases. On page exit the web
client attempts to release unseen reservations. The displayed lease and any
unreleased reservations remain subject to normal expiry.

## Current-user daily activity

`CurrentUserActivity` identifies `datasetId`, authenticated `userId`, the inclusive
UTC `window.start`, exclusive `window.end` and server `sampledAt`. The two
final workflow counters are `counts.annotationTasksSubmitted` and
`counts.finalTaskReviews`. The [workspace header](#statistics-reads-for-the-workspace-and-leaderboard)
also reports confirmed items, goals and streaks. The route has no client-selected
user or time window. It requires a current dataset role and returns an aggregate
for the signed-in user. A scan crossing midnight retries once for the new day,
then returns a retryable error if the window changes again.

Annotation activity counts committed normal or guided-migration submissions,
including completion with no review stage. Review activity counts committed
final task or migration-confirmation decisions, approved or rejected. Each
counter deduplicates dataset/image/task/user within that UTC day. Saves, imports,
skips and object decisions do not count. A committed correction submission
counts its final rejection, once per user/image/task/day. Historical immediate
reviewer corrections alone do not count. Reopening,
later rejection and superseding a decision do not retract historical activity.
Same-day replacement commits count once; a later-day submission or final-review
replacement counts on its new commit day. Compound review revisions use the
event's server commit time, not timestamps of locally staged review records.
Dataset-wide `DatasetStats` semantics remain unchanged.

## Whole-image progress

Dataset members can page the same projection at
`GET /datasets/{dataset_id}/progress/images`. It returns `building`,
`unavailable`, or `ready` with a revision and image-ID-ordered items. Use
`limit` (1–100, default 50) and send both `nextAfter` as `after` and the ready page's opaque
`revision` on continuation. The revision identifies the dataset, ordered set of image IDs
and enabled workflow configuration. It survives image edits and server restarts
when those inputs stay the same. Each page uses the latest ready projection,
so progress values on different pages can reflect different moments. If the
image set or workflow configuration changes, restart at page one on 409
`staleInspectionCursor`. Each row gives the number of enabled workflows remaining,
review-only and repair flags, and outside-coverage and unknown flags. A null
remaining count means unknown, excluded, or no enabled workflows. Ready pages
seek directly into the cached contributions.

A dataset member reads its own pass availability with
`GET /datasets/{dataset_id}/work-availability?kind=annotation|review`. The
kind's role is required (403 otherwise). Each entry gives `taskId`, `pass`,
`available`, and, when unavailable, a `reason` such as `noObjects`,
`objectsPending`, `claimedByOthers`, `preparationPending` or
`nothingAwaitingReview`. An assignment the account already holds counts as
available. `history` is true for an unavailable review pass with a visit that
`/work/review-previous` can reopen. The answer is advisory and comes from the
same role queues as acquisition. It needs no workspace, never claims or
prepares, and does not touch queue-choice dwell. Refetch on `datasetChanged`;
lease expiry sends no event.

Dataset members can read `GET /datasets/{dataset_id}/progress`. The initial
read starts a shared background scan and returns `status: building`. During a
refresh, `previous` holds the last sample when available. Show “Updating image
counts” until ready. After the membership check, a dataset-level scan failure returns `unavailable`.
Refetch on the session stream's `datasetChanged` or `resync` event and poll
while disconnected or unavailable. Failed scans can retry after two seconds. Revision numbers are decimal strings scoped to the
repository process. The sample time is UTC.

For a ready sample, `completeImages` is the number of indexed images with
verified terminal evidence for every enabled workflow. Hide the percentage
when either dimension is zero. Histogram index zero is the complete count.
The histogram sum plus `outsideFullCoverage`, `unknownImages` and
`noEnabledWorkflows` equals `indexedImages`. An excluded pair puts the
entire image outside full coverage. An unreadable image history contributes
one unknown. Each histogram image at distance one also contributes one
action to its workflow's `lastBlockers` row. If the prelabel model changes
after an annotator displays an Overview, the image still needs labeling.
Among unfinished histogram
images, repair takes precedence over preparation, followed by labeling only,
review only, or mixed labeling and review. These counts precede export split
and class selection and are independent of leases and assignment eligibility.

### Versioned pose templates

`GET /datasets/{dataset_id}/configuration/templates/{task_id}` returns
`expectedRevision`, `currentPin` and the ordered template `history` for
a pinned pose workflow. Both this read and the matching PUT require the
dataset's data-administrator role. PUT also requires CSRF and the displayed
configuration revision and pin.

Use `change.kind = "revision"` to append a layout. Supply `layout`, `previous`
(one keep destination or explicit drop per old slot), `added` (every new slot
without a predecessor), and `presentation` indexed by current slot ID. The
server derives the new pin. For labels, descriptions or colors alone, use
`change.kind = "presentation"` with the complete current presentation map.
PUT returns the updated resource. A stale revision or pin returns 409. An
incomplete mapping or incompatible layout returns 400. A workflow without
pinned history returns 404. Disabled workflows retain their selected models.
A structural revision still has to match each selected model's ordered keypoints.
Changing the template leaves execution disabled.

For displayed work, `editor.template` supplies the lease default for additions.
A pose's `geometry.templateRevision` identifies its own ordered slots. When an
item uses other revisions from the same workflow template, the server includes
them in the optional `editor.historicalTemplates` array. Read an existing pose
and write its edit using that exact revision. Reclaiming a saved draft retains
its lease default and the captured revisions of its edits. An unavailable
historical layout requires explicit resolution before editing.

## Review configuration and task statistics

Current task `review` configuration contains `workflow`, either `none` or
`approval`, and `allowReviewerCorrections`. Approval requires one reviewer.
Historical-only configuration fields, roles, task states and assignment kinds
cannot be introduced through current mutation endpoints.

`DatasetStats` reports `pendingTasks`, `inProgressTasks`, `awaitingReviewTasks`,
`needsCorrectionTasks`, and `completedTasks`. Each `perTask` entry uses `pending`,
`inProgress`, `awaitingReview`, `needsCorrection`, and `completed`, plus its
existing provenance and migration statistics. Each eligible image/task occupies
one state count. The task table and summary use this same contract. Audit review
records and contributor activity remain available through their existing APIs.

The image-scoped `imageReviewSubmitters` operation returns one entry per
submitted workflow. Match the editor's task ID to its current review round.
For a migrated image with a full-image confirmation and no current review
round, the entry identifies the worker who confirmed the image. An account
without a public GitHub identity still has a stable Labello user ID.

### Saved workflow reasons

`GET /datasets/{dataset_id}/images/{image_id}/reasons` requires a session and any
role in that dataset, matching image-state access. It returns `WorkflowReasonEntry[]`
projected from one authoritative event-log snapshot. Each entry identifies the
image, event sequence/ID, actor, timestamp, action, optional workflow and object
identities, optional text and structured exclusion category. Optional
`reviewDecision` preserves the recorded decision for review and revised-review
comments; absent values remain neutral comments rather than inferred rejections.
An inspection return produces a `work_returned_to_review` entry for each selected workflow, with the original actor, timestamp and reason.
The existing reason fields remain at the top level. Each entry additionally has
an optional `author` with `githubLogin` and `githubUserId`, resolved from current
server account data for that event's actor. Missing accounts produce `null`;
local accounts can have null GitHub fields. No account timestamps, display names,
roles, or unrelated accounts are included. Older responses without `author`
remain readable. This read-only transport metadata changes no persisted event. `currentRound`,
`superseded` and `currentExclusion` describe that snapshot's relevance. Historical
entries remain ordered by source event, with copied exclusion sources and the
legacy correction's identical review comment deduplicated. Blank text and known
internal annotation markers are omitted. The route does not claim assignments,
mutate history, or expose annotation geometry. Missing images return 404; role
and authentication failures follow the normal image-route rules.

The browser loads this resource under the assignment request's existing stale
response gate. A failed request fails the image load and remains retryable; it
does not masquerade as an empty reason history. No persisted event or state shape
changes. Correction explanations for several objects use explicit object labels
inside the existing optional submission reason and retain its 2000-byte limit.

## Assignment and image routes

| Method and path | Access | Input → output |
| --- | --- | --- |
| `GET /datasets/{dataset_id}/images/{image_id}` | Any role | No input → `ImageState`. For staged mixed histories the response includes the replayed v4 pose history. |
| `GET /datasets/{dataset_id}/images/{image_id}/review-submitters` | Any role | No input → `ReviewSubmitter[]`: image/task/user IDs and optional public GitHub login/account ID for current review-round authors (migration confirmation author if no round exists); no private account fields or history mutation |
| `GET /datasets/{dataset_id}/images/{image_id}/reasons` | Any role | No input → `WorkflowReasonEntry[]`; see [saved reasons](#saved-workflow-reasons) |
| `POST /datasets/{dataset_id}/images/{image_id}/return-to-review` | Reviewer or data admin | `ReturnToReviewRequest` → `ImageState`; exact sequence, atomic selected workflows |
| `GET /datasets/{dataset_id}/images/{image_id}/record` | Any role | No input → `ImageRecord` |
| `GET /datasets/{dataset_id}/images/{image_id}/encoded-preview` | Any role | `profile=standard_v1` (default), `data_saver_v1` or `thumbnail_v1` → bounded `image/webp`, `x-image-width`, `x-image-height`, `x-original-width`, `x-original-height`, `x-preview-profile` |
| `GET /datasets/{dataset_id}/images/{image_id}/detail` | Any role | Explicit bounded original-detail display; original encoded bytes and decoder-format MIME, `private, no-store` |
| `POST /datasets/{dataset_id}/images/{image_id}/admin/events` | Data admin | `AppendEventRequest` with permitted repair payload → `EventLogEntry` |
| `POST /datasets/{dataset_id}/images/{image_id}/rebuild` | Any role | No body → replayed `ImageState` |

Work uses the [tab-scoped commands](#tab-scoped-work). The server checks
the session, dataset role, exact assignment, workspace generation and expected
revision before committing a decision. A draft preserves partial work without
submitting the image. Earlier events remain available for replay and inspection.

## Dataset inspection and return to review

The bundled client lists images with `GET /datasets/{dataset_id}/inspect`.
Dataset members receive image IDs and filenames, an exact decimal-string
`total`, an index generation and a nullable `nextCursor`. The default
`limit` is 50 (range 1–100). Pass the returned token as `cursor` on the
next request. A changed generation, filter, sort, direction or dataset returns
409 with code `staleInspectionCursor`. Drop the cursor and request page one.
Refetch on the session stream's dataset change or reconciliation notice.

- `search` is a case-insensitive substring of filename, canonical, known or
  duplicate path, image ID or BLAKE3 hash. Detached identities never appear.
- `workflow`, `class` and `status` filter current annotations and configured
  workflow status. When both workflow and class are set, the annotation must
  have that workflow and class.
- `actor`, `action`, `from` (inclusive) and `until` (exclusive) must match a
  single recorded event. Times use RFC 3339 and are normalized to UTC. Actions
  use the event type or the workflow event kind.
- `sort` accepts `path`, `lastChange` or `status`. Ascending path is the
  default. Status order uses the lexically first status among configured
  workflows. An empty history sorts before dated changes. Image ID breaks
  ties. `descending=true` reverses the whole order.

For direct navigation, send `navigator=true` on the first page. Its
`navigator` contains an opaque `seek` token, the zero-based `position` of
the optional `locate` image ID when it matches, and `groups` with zero-based
`start` values and `label` strings. Labels use the UTC day of the latest
event for last change, the sort status for status order, and an empty string
for missing values or path order. More than 2,048 groups yields an empty
group list. Pass `seek` and zero-based `offset` together with the same filters
and order to read a window directly. Neither form combines with `cursor`.
Stale tokens follow the same 409 contract as cursors.

For a progressive grid, send `navigator=true&layout=true`. This first page
omits annotation previews and may include a verified `thumbHash` on each tile.
Follow with `previews=true&offset=0&seek=…` using the same filters and order
to obtain marks for the same generation. Restart on a stale seek.

For the rest of the grid, use `layout=true` with `seek` and `offset` instead
of `navigator`. This form prepares missing ThumbHashes and returns compact
tiles in the same order, without the directory, admin columns or marks.
A hash may be absent when its source cannot be verified or decoded, or
preview capacity is exhausted. Neither layout form accepts `previews=true`.

With `navigator=true` and either `layout=true` or `previews=true`, a nonempty result
includes `navigator.aspectRatios`. This array gives the width divided by the
height of each matching image in display order, across all pages. Members can
lay out the grid before the thumbnails arrive. Exact pixel dimensions and
paths remain data-admin columns. Offset and cursor reads omit this array.

With `previews=true` each tile carries a `preview` of committed visible
annotations. This applies whole-image overlap suppression before the workflow
and class filters. Other filters select images. The preview includes a total
matching `count` and at most 48 marks in annotation order, with a combined
budget of 256 keypoints and edges. A pose that cannot fit is skipped whole.
Boxes use normalized x, y, width and height. Poses include positioned x, y,
visibility triples and zero-based edges between them using the same layouts
as the detail read. Optional `thumbHash` bytes describe the unmarked image.
A generation change during preview assembly also returns `staleInspectionCursor`.

Each page also carries `workflowNames`, keyed by configured workflow ID.
Data-admin tiles include `admin` with width, height, decimal-string byte size,
canonical path and completed workflow count. The denominator is the number
of configured workflows in the page map. Other members receive compact tiles.

Members read `GET /{image_id}/annotations` under the inspect route for
committed, visible box or skeleton geometry. Overlap suppression uses the
whole image and the exact-version review priority before pagination. The
first page includes the configured `workflowStatus` map. Each item identifies
its annotation, workflow and class, with `objectGroupId` for linked objects. Skeletons carry
edges from the pinned layout when available, or from the configured legacy
layout when the keypoint names and order match. Page in ascending
annotation ID order with `limit` (1–100, default 50). Send `nextAfter` as
`after` together with the opaque `revision` from the first page. It binds the
dataset configuration, image ID and image sequence. On 409
`staleInspectionCursor`, discard the pages and restart. Use the separate
decimal-string `sequence` for return commands.

Under the same inspect route, `GET /{image_id}/metadata` requires data-admin
access and returns dimensions, byte size, paths and workflow status on demand.
Members may read `GET /{image_id}/timeline` in descending sequence order.
Continue with the returned `pinnedSequence` and `nextBefore` as `before`.
Every persisted event, including legacy events, has a row containing its sequence,
UTC timestamp, actor, action and workflow IDs. Workflow actions
identify the individual preparation, opening, seen, confirmation or draft/edit save.
The ordered `reviews` list preserves each recorded target, decision and human
comment, including replacements, confirmed reviews and historical missing-object
rejections. A unanimous decision also appears in `decision`. Mixed revisions
have a null scalar decision. Correction reasons and review comments can differ.
Historical adjudications expose their decision and resolution. Migration exclusions
carry `exclusionCategory` and an optional note in `reason`. A reopened disposition
describes its recorded status even when it carries forward an earlier exclusion.
Import, edit, deletion and return reasons appear on their originating events.
Assignment, draft, task-state, import initialization, migration link, dependency,
pass and confirmation events without a recorded review or public reason carry
the action and workflow identities. Draft edit notes remain private to the draft.
The projection omits geometry, assignment secrets and raw event bodies. Counts and sequences travel as
decimal strings. Both reads exclude detached identities.

Reviewers and data admins can `POST /{image_id}/return` under the inspect
route with the return request described below, using a decimal-string
`expectedSequence`. Success returns the current sequence. A sequence mismatch returns 409 with code
`staleInspectionSequence`. On conflict, fetch
fresh state, retain the typed reason, and reconfirm with a new request ID
and sequence. After a lost response, retry the original body.

The legacy explorer remains available. All dataset members may list indexed images and read their previews and current
annotations, including completed images outside their assignment queue. Search,
workflow, class and workflow-status predicates apply before pagination. With no
workflow/class/status filter, only the requested page loads annotation state;
search and ordering use the image index. State-dependent filters evaluate
rebuildable, process-local per-image summaries before selecting the page.
A cold summary loads authoritative image state once;
subsequent queries reuse it until that image changes. Configuration defaults and
image records come from the current request, not cached workflow definitions.
A workflow filter identifies configured workflow status, including Pending on
unannotated images; selecting a workflow alone need not reduce the image count.
With All workflows, Completed requires every currently configured workflow
(including disabled workflows) to be Completed, and a dataset without workflows
matches no completed images. Historical workflow IDs do not affect this check.
With a specific workflow selected, Completed checks only that workflow. Other
status filters match any workflow when no workflow is selected. Browsing
and changing overlay visibility require no assignment and append no events.

`POST /datasets/{dataset_id}/images/{image_id}/return-to-review` requires a
reviewer or data-admin role and the normal CSRF checks. Its JSON body is
`ReturnToReviewRequest`: `requestId`, `expectedSequence`, `taskIds` and `reason`.
Select 1–100 distinct configured workflows and supply a nonblank reason of at
most 2000 UTF-8 bytes. The server requires an exact image sequence and enabled,
completed approval workflows without an unexpired assignment. It rejects the
entire selection if any workflow is ineligible. Active leases are not stolen.

Success returns the replayed `ImageState` with the selected workflows submitted
for fresh review rounds. Geometry and previous decisions remain unchanged.
Stale state, active work, ineligible workflows and conflicting request-ID reuse
return 409. An identical request by the same actor is idempotent across restart
and later work; it returns current state without appending another event.
Request identity is scoped to the dataset image. Other roles cannot mutate
through this route, and ordinary event ingress cannot forge its server event.

## Encoded working previews

Standard v1 resizes to at most 1600 pixels on the longest edge and encodes
lossless WebP. Data Saver v1 uses at most 1280 pixels and lossy WebP quality 80
(on libwebp's 0–100 scale). Thumbnail v1 uses a 256-pixel maximum edge and the
same lossy quality for gallery proxies. No profile upscales. All preserve the existing
Triangle resize at the decoder's native channel depth followed by RGBA8
conversion, first-frame behavior, and no EXIF orientation or ICC conversion.
Standard decoded RGBA, including transparent RGB, is identical to the legacy
1600 preview. Original record dimensions remain authoritative for geometry.

Both routes authenticate and authorize each request, including cache hits, and
recheck session, roles, and image index after worker completion. Source content
is verified against its authoritative BLAKE3 hash before every cache read.
Responses use `Cache-Control: private, no-store`; encoded dimension and profile
headers are exposed by credentialed CORS. Encoded responses are at most 16 MiB.
Limits are configured under [previews](configuration.md#image-preview-limits).
Oversized source/pixel/decoder requests return 413; full preview admission queues,
cache ownership conflicts, exhausted cache quota, or stale source identity return
409; unsupported/unavailable sources and decoding failures return 422;
unavailable cache/encoder failures return 500.
Errors never include source paths or decoder text.

The web client requests encoded working previews. The selected profile
determines the longest edge and compression. The original image dimensions
remain authoritative for geometry.

### Explicit original detail

`GET /datasets/{dataset_id}/images/{image_id}/detail` returns the bounded
original representation to an authorized dataset member.
Detail reads share preview source-byte, pixel, decoder-header/allocation
and worker limits, secure source opening/hash verification, and final
session/role/index checks. They return original source bytes without a derived
cache entry. The web client requests original detail only on demand and
only for images up to 33,554,432 pixels. It rejects a declared content length
or received blob larger than 64 MiB. The browser decodes the image. Its
dimensions must match the original dimensions from the preview, allowing
swapped axes for orientation. The canvas displays stored pixels with
`image-orientation: none`. See [preview limits](configuration.md#image-preview-limits)
for the server's separate decoder budget.

Working images and preloaded previews use Data Saver v1. A preview failure
never triggers an automatic original request. Aborting superseded image
transfers leaves assignment claims running so the coordinator can release
obsolete reservations. Server workers already started retain their configured
bounds through completion and cleanup.

## Manual migration routes

Guided conversion uses the displayed assignment and `/work/command`. Objects
resolves the selected guide. Overview can revisit a guide, reconcile its
companion, or create, edit and remove a discovered pose. Confirming Overview
submits the image. See [annotation workspace commands](#annotation-workspace-commands).

## Dataset import routes

The common activity list at `GET /jobs` includes the bootstrap administrator's own imports. Their IDs also resolve at `GET /jobs/{id}`. The import payload includes the durable UI URL, confirmed file count and accepted byte count. The session SSE stream sends `importProgress` with the job ID, phase, confirmed files and accepted bytes to its authorized owner. Reconnect by reading the job again.

A succeeded import job's `dataset` links to its published destination while
the caller retains a dataset role and the published import identity still
matches. The owner can reopen the job after losing dataset access. Its
`dataset` field is then null, as it is before success or after failure or
cancellation.

| Method and route | Contract |
| --- | --- |
| `POST /jobs/import` | Reserve a new destination and start a browser or server-folder job. The folder name supplies default destination fields. Requires an idempotency key. |
| `POST /jobs/import/{id}/files/register` | Register up to 256 identities with an idempotency key. Use the returned file ID to upload bytes. |
| `POST /jobs/import/{id}/files/{file_id}/chunks` | Send raw bytes with the idempotency key, offset, length and digest headers. The confirmed offset is a decimal string. |
| `POST /jobs/import/{id}/files/resume` | Match up to 256 rehashed files by relative path, byte size and full BLAKE3 digest. Results follow request order. A new path returns null and a conflicting identity returns 409. |
| `GET /jobs/import/{id}/detection` | Inspect complete staged descriptors within the parser byte limit. Return opaque descriptor IDs, suggested profiles, splits and destination fields. |
| `POST /jobs/import/{id}/dry-run` | Submit the source selection, attestations, authority, optional mappings, and optional destination fields `datasetId` and `name`. A destination collision returns a field error on `datasetId`. The first edit omits the revision. Later edits must supply the current revision. Returns the versioned draft with output counts, transformations, per-diagnostic `requiresAcknowledgement` and `acknowledged` flags, and the accepted hash when committable. |
| `GET /jobs/import/{id}/draft` | Recover the current draft after a reload or a conflicting edit. An owned import awaiting its first check returns 404 while registering, uploading or sealed. Missing or inaccessible jobs also return 404. A stale plan or an incompatible job phase returns 409. |
| `POST /jobs/import/{id}/commit` | Supply the accepted hash and exact draft revision. A stale pair returns 409. An exact retry after publication returns the existing destination. |
| `POST /jobs/{id}/cancel` | Acknowledge cancellation after storage confirms it. Publication is protected. |

All import routes require a bootstrap-administrator session. Job routes also
require ownership of the import. A missing/disabled import service returns
409. Mutating routes marked "Idempotent" require exactly one
`idempotency-key` with the same syntax as migration routes. Reusing a key for a
different operation or request is a conflict; a completed identical request
replays its response.

| Method and path | Additional contract | Input → output |
| --- | --- | --- |
| `GET /jobs/import/capabilities` | Same import-admin and root grants | Availability, `serverRoots` (ID and display name) and decimal-string `uploadChunkBytes`; responses carry `Cache-Control: private, no-store` |
| `GET /import-capabilities` | Authorized roots are filtered per actor | No input → `ImportCapabilities` |
| `POST /import-roots/{root_id}/browse` | Granted opaque root, directories only | `BrowseServerImportRootRequest` → `ImportBrowsePage` |
| `GET /imports` | Owned jobs only | No input → `ImportJob[]` |
| `POST /imports` | Idempotent | `CreateImportRequest` → `ImportJob` |
| `GET /imports/{import_id}` | Owned job | No input → `ImportJob` |
| `POST /imports/{import_id}/files/register` | Idempotent; 8 MiB body | `RegisterImportFilesRequest` → `RegisterImportFilesResult` |
| `POST /imports/{import_id}/files/{file_id}/chunks` | Idempotent; advertised chunk limit | Raw bytes plus `upload-offset`, `upload-length`, and full BLAKE3 `digest` headers → `ImportChunkResult` |
| `POST /imports/{import_id}/source/browse` | Owned editable job, completed files only | `BrowseImportSourceRequest` → `ImportBrowsePage` |
| `POST /imports/{import_id}/yolo-descriptor/inspect` | Owned job | `InspectYoloDescriptorRequest` → `YoloDescriptorInspection` |
| `POST /imports/{import_id}/seal` | Idempotent | `SealImportRequest` → `SealImportResult` |
| `POST /imports/{import_id}/preflight` | Idempotent | `StartImportPreflightRequest` → `ImportJob` |
| `GET /imports/{import_id}/plan` | Current accepted/preflight plan required | No input → `ImportPlan` |
| `PUT /imports/{import_id}/plan` | Idempotent | `UpdateImportPlanRequest` → `ImportPlan` |
| `GET /imports/{import_id}/diagnostics` | Limit bounded by capabilities | `ImportDiagnosticsQuery` → `ImportDiagnosticsPage` |
| `POST /imports/{import_id}/commit` | Idempotent; reauthorizes every attempt | `CommitImportRequest` → `CommitImportResult` |
| `POST /imports/{import_id}/cancel` | Idempotent; not committing/succeeded | `CancelImportRequest` → `CancelImportResult` |

Both generated browse operations require session CSRF and accept up to 1 MiB
of JSON. Send `relativePath` (default `""`) and `offset` (default `0`).
Staged browsing also requires `mode` (`descriptors` or `images`). In descriptor
mode an optional `profile` filters the listing using the edited format. Its
default is the stored job profile. Browsing leaves the saved profile intact.
The response contains the directory's `relativePath`, `entries` (name, relative
path, kind and nullable staged file ID) and nullable `nextOffset`. Follow that
offset within the same listing, or request offset zero to refresh it. The
server sorts directories first, then files, each by relative path. Select a
descriptor by `fileId` and an image representative by `relativePath`.
A denied root grant returns 403. Another owner's job returns 404, a closed
job returns 409, and unsafe paths return 422.

## Dataset export routes

Every route requires a current authenticated dataset **DataAdmin**. POST
requests retain the session CSRF requirement. Control JSON is limited to 1 MiB.
Capabilities report availability and limits; unavailable operations return 409.
Jobs are private to their dataset, and current role checks apply to retained
jobs too. Transport DTOs live in `labello-wire/src/export.rs`.

| Route | Request and response |
| --- | --- |
| `GET /datasets/{dataset_id}/exports/capabilities` | `ExportCapabilities` |
| `GET /datasets/{dataset_id}/exports` | Retained `ExportJob[]` |
| `POST /datasets/{dataset_id}/exports` | `ExportOptions` → capturing `ExportJob` |
| `GET /datasets/{dataset_id}/exports/{job_id}` | Current `ExportJob` |
| `POST /datasets/{dataset_id}/exports/{job_id}/start` | Ready job → building job |
| `POST /datasets/{dataset_id}/exports/{job_id}/cancel` | Cancellation state |
| `GET /datasets/{dataset_id}/exports/{job_id}/download` | Verified streamed ZIP attachment |

Options include profile, task/class identities, a nonempty `splits` filter, a
required fallback split, and optional per-image split choices. Omitting `splits`
preserves the previous all-splits behavior. Capabilities advertise absent size
quotas as `null`; explicitly configured numeric limits remain supported. A completed archive above the current archive byte limit returns 413 with code
`archiveTooLarge` and no field errors. Completed downloads send `application/zip`,
a safe generated filename, content length, `private, no-store`, and `nosniff`.
GET returns a quoted archive digest as the ETag. A matching
`If-None-Match` yields a bodyless 304 after the checks for that method.
Download checks authorization again after checksum I/O. The browser streams the authorized attachment directly.

Missing jobs return 404; busy workers, source changes, and invalid lifecycle
operations return 409; limits return 413; incompatible selections and invalid
source geometry return 422; storage and verification failures return a safe
500 category. Error messages exclude source paths and geometry. Preflight
blockers and omissions are recorded in the job summary; see [export](export.md).

## Prelabel evidence

`SessionInfo` from `GET /me` and `POST /auth/local-admin` includes
`prelabelAvailable`, true only when the server has a configured prelabel service.
The server runs the configured model and signs its original geometry and execution
evidence. Display records the source identity. The server accepts that captured
evidence after edits or a reset. Historical evidence retains its execution
provider and its browser-reported or server-generated trust classification.

Data admins read bound workflows at `GET /datasets/{dataset_id}/predictions`.
Each row identifies the workflow, annotation kind, model configuration, preparation
status and latest run. An enabled workflow paused for its selected configuration identifies its scope and update time. Disabled workflows report the disabled blocker.
On selection changes, post `{workflowIds}` to `/datasets/{dataset_id}/predictions/dry-run`
for per-workflow counts, reusable predictions, pause scopes, blockers and a revision.
Post `{selection, revision}` to `/datasets/{dataset_id}/predictions/generate`.
A changed selection revision returns HTTP 409 with field error `revision.staleRevision`
before job admission. Successful generation returns a job resource. The session SSE feed delivers job progress and dataset job changes for authorized Activity reads.
Both POST operations require normal CSRF protection.

Dataset data admins preview a reset or resume with
`POST /datasets/{dataset_id}/predictions/scope/preview`. The JSON request has
`action` (`reset` or `resume`) and a `scope` tagged by `kind`. A `dataset`
scope takes no IDs, `workflow` takes `workflowId`, `model` takes `configId`,
and `intersection` requires both. Model scopes select a model configuration ID.
The response gives the opaque `revision`, matching workflow/configuration pairs
under `scopes`, and the counts `retainedResults` and `affectedRuns`. Both counts
are zero for resume. Each pair reports `paused`, and nullable `runId` and
`updatedAt` from its last scope change. A dataset preview includes historical
pause records even if a workflow's model binding has since changed.

After confirming the reset consequences, post the same action and scope with
the preview's `revision` to `/datasets/{dataset_id}/predictions/scope`. Both
routes require cookie-session CSRF protection. Success returns HTTP 204. Read
the preview and Predictions again to refresh. A stale revision gives HTTP 409
with field error `revision.staleRevision`. An action with no work to perform
also gives HTTP 409. An unknown workflow/model intersection gives HTTP 400.
When the server has no prelabel service, the scope routes return HTTP 422.

When an annotator accepts a displayed suggestion through `/work/command`,
the server verifies its captured evidence and records immutable prediction
provenance alongside the human revision. See [Model prelabels](prelabels.md).

### Bounding-box visibility configuration

Dataset metadata and `UpdateDatasetConfigRequest` include
`boundingBoxVisibility: { "iouThreshold": 0.9 }`, defaulting to 0.9 when omitted.
The existing data-admin configuration route owns updates. Values must be finite
and within `[0, 1]`; invalid JSON values fail extraction. Image state responses
retain all annotation records and carry the current visibility policy so shared
clients can filter consistently. The policy does not authorize mutation of
hidden records or bypass assignment ownership. See
[configuration](configuration.md) and [workflow policy](workflow-policy.md#overlapping-box-visibility).

### Bounding-box Objects commands

The server provides three authenticated JSON POST operations. Each command requires dataset annotator
authorization and checks CSRF for cookie sessions. The wire schemas are in the [generated OpenAPI document](../crates/labello-api/openapi.json).

| Operation | Request and result |
| --- | --- |
| `/work/box-objects/acquire` | Supply `datasetId`, `taskId`, optional `prefetch` and optional `excludedAssignmentIds`. A claimed item contains its lease, image, task, source identity and opaque revision. The other outcomes are `empty`, `blocked` with a typed reason, and `retryLater`. |
| `/work/box-objects/display` | Send dataset, image, task and assignment IDs when the worker opens the item. The server acknowledges display, renews the lease and returns the current item revision. Acquisition and availability reads leave seen history untouched. |
| `/work/box-objects/confirm` | Submit the displayed target, its `expectedRevision` and a stable `operationId` to confirm without edits. An identical retry returns the committed event ID and operation ID. A stale revision or a different confirmation for the same lease returns 409. |

Foreground and prefetch check the captured task fingerprint before reusing a
lease. If it has changed, acquisition releases the stale reservation and searches
for eligible work. Saved drafts and visit history survive the release. A disabled
workflow, failed preparation, pending-overview cap, reservation limit or balance
limit yields a blocked reason.
Temporary contention and pending model preparation can yield `retryLater`.
Command failures include a public code, message, field errors and the same
request ID as the response header. The OAuth callback is a browser navigation
with a 303 Location response.

## Session change stream

Open an EventSource on `/api/events` through Caddy (`GET /events` on the
server). The endpoint requires a session cookie. Each SSE message has an
`id` consisting of the server incarnation and a connection-local sequence.
The global keybinding set includes the account preference `continueWithOtherWorkflows`. It defaults to false when absent. A queue-choices response repeats the preference for use at exhaustion.

Saving account keybindings sends `preferencesChanged` to each active session of that account. The frame contains only its type.

The JSON in `data` follows the generated `SessionEvent` union. Example frames:

```text
id: 647089fb-e72e-4ad5-8f2b-39c053dd58f3:1
data: {"type":"resync"}

id: 647089fb-e72e-4ad5-8f2b-39c053dd58f3:2
data: {"type":"datasetChanged","datasetId":"training"}
```

Subscribe before reading. On `resync`, refetch current authorized resources.
Every connection starts with this message, including reconnects with
`Last-Event-ID`. A slow consumer also gets a resync when the process-local
256-notice buffer overruns. Within a burst, repeated changes to the same resource
can produce one invalidation. A dataset change invalidates workflow availability,
presence, statistics and dataset reads for current members. Data admins receive
`datasetJobsChanged` for their dataset, and an import owner with bootstrap
authority receives `importsChanged`. Fetch job details with the usual authorized
read. The 15-second `heartbeat` also invalidates time-dependent lease reads and
account identity projections (session profile, account directory, and names on
peer activity). Refresh those projections on the fixed heartbeat cadence so
account creation or an OAuth profile refresh cannot disclose login timing to
other users.
Logout closes the stream. Expiry is checked at delivery and on heartbeat.
Keep polling as a fallback during disconnection.

## Job activity

Dataset data administrators can start a managed ingest with
`POST /jobs/ingest` and a JSON body containing `datasetId` and a UUID
`operationId`. Retrying the operation as the same account returns the
original job while its control exists. Changed inputs conflict. Admission
allows one active scan per dataset and four across the server.

`GET /jobs?limit=50&before={id}` returns visible jobs newest first. Use the
last visible ID as the exclusive cursor. Ordering uses creation time in milliseconds, then descending ID for ties. Imports use their durable creation timestamp even when their ID is random. Older snapshot and conversion controls use the creation time encoded in their UUIDv7 ID. Page sizes range from 1 to 100.
`GET /jobs/{id}` returns the kind, dataset, creator, phase, progress,
cancelability, outcome, next action and diagnostics link. Resolve the link against the API base directory (for example, `/` or `/api/`). Ingest diagnostics
at `GET /jobs/{id}/diagnostics` count new, restored and detached images,
changed paths, duplicate files and unreadable entries. Paths and filenames
stay out of activity and SSE responses. Legacy ingest routes continue to
serve the existing data-admin representation.

`POST /jobs/{id}/cancel` requests cancellation. A queued or scanning job
enters `cancelPending` until the worker acknowledges it. Ingest and snapshot publication fence cancellation. Export workers accept cancellation until durable success. Authorized sessions receive `jobProgress`
events with the ID, dataset, phase and processed/total counts. Refetch the
resource on completion or resync. Counts saturate at the unsigned 32-bit limit.

Ingest, import, export, snapshot creation, prediction and conversion expose activity resources. Each adapter projects its durable
controls into `JobResource`, supplies its typed `JobPayload`, and uses the same
authorization for listing, detail, diagnostics and cancellation. Import
visibility requires the creator and bootstrap access. Dataset jobs require
current dataset data-admin access. Per-kind controls own publication,
cancellation acknowledgment, diagnostics and retention.

### In-place conversion

Dataset data admins can preview a conversion with
`POST /jobs/conversion/dry-run`. The request contains `datasetId`,
`sourceTask`, and `destinationTask`. For a new destination, `copyWorkflow`
names the skeleton workflow to copy. The response counts images, pending guides,
annotated guides, exclusions, outstanding Objects visits and conflicts, and lists
admission blockers and an opaque `revision`. A `configurationChanged` blocker means the saved conversion no longer matches the source or destination configuration. Outstanding visits include unresolved correction-pass items. New previews with blockers return machine-readable `blockerCodes` in the same order as the existing `blockers` entries. Older controls may only have `blockers`. Preview and job conversion counts include `workflows` with source, destination and optional copied workflow IDs and display names. Historical controls may omit this field.

On a writable annotation conversion Overview at the full-image cursor,
`createDiscovery {geometry}` creates a missing pose. `editDiscovery
{annotationId,expectedVersion,geometry}` updates one discovery and
`removeDiscovery {annotationId,expectedVersion}` removes it. Supply the
displayed pose template revision and slots. Each command returns `committed`
with its receipt and `discoveryId`. A lost response can be replayed with the
original operation ID and identical input. The lease stays active and these
commands preserve image submission for the separate Overview confirmation.
Redisplay the same target to read the new revision. A stale version, stale
editor revision or independent companion conflict rejects the mutation.

An Objects lease for a migration group includes `editor.guide` even when
the group was created at import and there is no `editor.conversion`. The
guide pairs the current source box with its imported version (version 1)
or the version captured by a later conversion job. The annotator can use
`resolveGuide` to save a pose or exclude that group after display. The
lease determines the group and the reserved output ID.

On an assigned converted workflow, annotators and reviewers receive `editor.conversion` for the assignment’s image and task. Its guides exclude skipped groups and include the source geometry, frozen revision, disposition and reserved output ID, including excluded guides at Overview. Count annotated and excluded dispositions toward resolved guides. Discoveries are separate. Each discovery identifies the current pose and linked box versions, the pose revision used for derivation, and whether the box is derived, independent (edited or reviewed), or missing. The `companionReviews` list gives effective review receipts for the current linked box versions, with the pass, reviewer, timestamp and decision. Overview confirmation is reported separately. In review Overview, an excluded guide with a live source and no outstanding dependency can be posed through `submitCorrection` with its object group ID and expected disposition version. The server applies the captured template and reserved output ID in the review transaction.

On a displayed annotation Overview, `revisitGuide` takes `objectGroupId` and
`expectedDispositionVersion`. Send it through `POST /work/command` when the
editor lists that capability. The command records the selected resolved guide.
Redisplay the same lease to recover `editor.guide`, including after a reload.
On this lease `resolveGuide` returns a `committed` receipt and restores the
full-image cursor after the guide is resolved. The original Objects receipt
remains in history.

An editable full-image Overview can also accept `reconcileCompanion` with
`annotationId`, `expectedSkeletonVersion` and `expectedBoxVersion`. Use the
current box version to consent to replacing an independently edited, reviewed or
deleted box. Use null for a discovery without a recorded link. The server
checks origin and both versions, appends the derived box and link together, and
returns a `committed` receipt. An intervening human edit returns 409. Both
commands bind the tab, lease generation and workspace revision. Replaying a
committed operation with the same input returns its receipt.

For ordinary box work, optional `editor.companionGuides` pairs a visible
derived box ID and version with the keypoints of its exact source pose version.
Edges come from that version's pinned layout when available. A human edit or
review retires the overlay for that version. Select and save using the displayed
box identity. Editor pose coordinates use the closed unit interval. The projection
clips floating-point roundoff at an image edge while retaining the stored pose.
Each `editor.suggestions` entry includes its retained `confidence` on the unit
interval.

`POST /jobs/conversion` takes the preview’s `revision`, the same selection in `task`, and a UUID in
`operationId`. The returned conversion job supports the usual activity,
diagnostics and cancel routes. Job progress counts images with published
selections. Completion makes the destination available for human annotation.
An exact retry returns the original job. To resume a canceled conversion,
preview the same selection again and use a fresh operation ID. Stale starts return HTTP 409 with field error `revision.staleRevision`. A blocked resume returns HTTP 409 and leaves the canceled job and its published selections intact.

A displayed converted Objects item includes `editor.guide` with the source box,
current and frozen geometry and versions, deletion status, output ID, disposition
and reconciliation flag.
The `resolveGuide` annotation intent accepts a skeleton or an exclusion with
its category and optional note. When reconciliation is required, supply the
current guide version in `reconcileVersion`. Command revision, tab ownership
and receipt checks also apply. Overview uses the existing confirmation command.

### Export and snapshot delivery

Dataset data admins can read and cancel each other's export and snapshot jobs.
Both adapters publish durable phase and image counts through the session event
stream. The creator is recorded on admission. Older export controls display
`unknown` when their creator was never recorded.

| Method and path | Request and response |
| --- | --- |
| `POST /datasets/{dataset_id}/exports/dry-run` | Takes `{options}` and returns a revision, counts, omission reasons and blocker examples. Split conflicts carry the image ID and recognized memberships. An archive-wide blocker has reason `archiveQuota` and decimal strings `projectedBytes` and `limitBytes`. |
| `POST /jobs/export` | Takes `{datasetId, options, revision}`. Returns the uniform job after validating the selected revision. A changed selection or dataset returns 409 with field code `staleRevision` before any job enters Activity. |
| `GET /datasets/{dataset_id}/exports/{job_id}/diagnostics` | Ordered omission and blocker rows. Pass `offset` and `limit` (1–100, default 50). Continue at `nextOffset` until null. Older controls supply their retained samples. |
| `POST /jobs/snapshot` | Takes `{datasetId, idempotencyKey}`. A UUID key is scoped to the dataset and creator. Concurrent submissions and later retries return the same job. |
| `GET /datasets/{dataset_id}/snapshots/catalog` | Returns the copy's label, included and omitted asset categories, and summary rows. Byte sizes are decimal strings. |
| `GET /datasets/{dataset_id}/snapshots/{snapshot_id}/manifest` | Downloads the snapshot's original manifest bytes. |
| `GET /datasets/{dataset_id}/snapshots/{snapshot_id}/archive` | Streams a TAR containing the manifest and its members at their original relative paths. |

Single-member downloads remain available under `files/{path}`. Use the
job's `diagnosticsLink` for export details. All three snapshot download
forms require current dataset access and send `Cache-Control: private, no-store`.

## Tab-scoped work

All workspace operations use POST with the session cookie and CSRF header.
Open a fresh workspace at `/workspaces` for each document, including a duplicated
tab, and each new visit after departure. Keep the returned opaque handle in memory.
Reusing a live handle identifies both callers as the same workspace.

| Route | Request and result |
| --- | --- |
| `/work/queue-choices` | Submit the workspace selection for annotation or review. Returns a row per unreserved workflow pass, its image and last-workflow counts, downstream review demand, estimated yield, an optional switch, pass exhaustion and the account continuation preference. Send `stayHere` and the active suggestion ID to dismiss at an item boundary. This command never claims. |
| `/work/acquire` | Select a dataset, task, annotation or review, and Objects or Overview. Foreground and prefetch share the four acquisition outcomes. A claimed projection includes the source, revision, writable flag and decimal-string generation. Repeat a lost claim with the same selection and exclusions. |
| `/work/display` | Acknowledge display of an exact writable generation and renew its lease. Acquire provides the read-only view for sibling tabs. |
| `/work/takeover` | Submit the observed generation for an active assignment owned by the same user. Use the returned assignment ID and generation for subsequent commands. |
| `/work/confirm` | Confirm a displayed bounding-box Objects annotation with its revision and operation ID. Keep the operation ID across retries, including after a lost response. |
| `/work/skip`, `/work/release` | Release the exact generation. The optional query flag `unseenOnly=true` returns 409 if the assignment was already displayed. The client sets it for queue cleanup. Skip retains persisted partial work. Include the skipped assignment ID in the next claim's exclusions to prefer a different item. |
| `/work/leave` | Release this workspace's original reservations for the selection, including unacknowledged claims. Include the assignment IDs and generations obtained through takeover in the optional `transferred` map. Stale generations leave the successor's work active. The optional `followedSuggestion` flag records an explicit choice when the session has an outstanding offer. |

An owner can use the workspace takeover command to resume an eligible assignment recorded before workspace generations were introduced.

### Queue diagnostics

The admin read shares progress replay and reports `ready` with a `sample`,
or `building` or `unavailable` with a nullable `previous` sample. Sampling
does not claim work. The response has no user, image or task identifiers.
Counts can overlap. `lastReviewImages` includes full-coverage images awaiting
approval on their last workflow. `noIndependentReviewerImages` counts those
without a path through pending Objects and an independent Overview using
currently granted roles. Unassessable cases are counted separately. The check
does not simulate live availability or grant a self-review exception.

Across full-coverage images, `awaitingReviewImages` includes any submitted
workflow. `reviewCapacityBlockedImages` estimates how many of those images
lack independent capacity across the submitted workflows. It counts a distinct
noncontributor per pending Overview and checks whether the remaining
reviewers can cover every pending Object. Invalid targets cannot prove a
shortage.
`awaitingOverviewImages` counts images with one or more annotation or review
Overviews open after Objects, including passes with no Objects and held work.

The median starts at the earliest assignment creation for an enabled workflow,
including prefetch. The mean starts at the first recorded display. Both end
at the latest completion time across enabled workflows on currently complete
images. Today's count uses UTC and only display-timed completions. Missing
timings are null. The oldest eligible work uses the earliest task update
(dataset creation for untouched tasks) among full-coverage candidates with
an available annotator grant or independent reviewer grant. The estimate
excludes pending preparation, conflicting leases and Objects stopped by the
Overview limit. It does not simulate reviewer exceptions or personal history.

Activity covers up to 4,096 recent first displays. Positive gaps up to five
minutes for the same account and role estimate active person-time. A change
of task counts as a switch. `meanAfterSwitchSeconds` averages display to
confirmation for the first assignment after such a change, when recorded.
`observedCompletions` counts display-timed completions from the earliest to
latest display in the sample. Divide this count or the number of switches
by `observedActiveMillis` in hours to estimate the corresponding rate.
A zero denominator gives no rate.
Explicit non-exhaustion suggestion responses and displaced reservations are
separate, saturating counters for the lifetime of the dataset repository in
the server process. They are advisory and never used for scoring or access.

### Annotation workspace commands

Each `workflows` row represents one `taskId` and `leadingPass`. Counts cover
the whole pass. Yield uses up to eight unreserved images. `suggestedTaskId`
and `suggestedPass` together identify a row, or both are null. `exhausted`
refers to the selected pass. The sibling pass takes priority when the selected
pass runs out or the sibling clears the same-workflow threshold after dwell.

An active offer includes a `suggestionId` for that confirmation boundary.
To stay, echo it as `dismissedSuggestionId` and set `stayHere` to suppress
the immediate suggestion. An unacknowledged dismissal can accompany the
next ranking request with the original ID and `stayHere` false. This keeps
later confirmations and lets that boundary offer a new suggestion. Retries,
unmatched IDs and ID-free dismissals do not reset dwell or count a response.
IDs expire with the visit or after 32 subsequent confirmations. Exhaustion
has no active offer ID.

When the server suggests a workflow, `suggestionReason` explains the choice.
During active work, `higherYield` means the alternative cleared the switch
threshold. At exhaustion, `lastWorkflow` means at least one available image
needs only this workflow, `completionPriority` means the selected workflow
has positive estimated yield without any such images, and `available` means
the best score is zero. Without a suggestion the field is omitted. Older
servers may omit it even with a suggestion. The client can still offer
the switch without inferring a reason from counts. See
[completion balance](assignment.md#completion-balance).

When a review pass is unavailable, `POST /work/queue-choices` can return
`previousReview: {imageId, assignmentId}` for the worker's most recent
displayed visit in that dataset, workflow and pass. A reviewer at the empty
queue can post `{selection, previousReview, operationId}` to
`/work/review-previous` under the same session and workspace. A `navigated`
result includes a receipt and workspace target for `/work/display`. A
`blocked` result supplies `historyBoundary` or `independentReviewerRequired`.
A changed target, closed workspace, occupied lease, or active source cursor
returns 409. An identical committed request returns its recorded navigation
receipt. After an unanswered reopen, clients retain that operation ID across
transient receipt-retrieval failures while the same owner and workspace remain
active. Reopening retains the completed review in history.

`POST /work/command` requires the assignment role (annotator or reviewer), CSRF, a workspace
target with lease generation, an operation ID, an expected revision and a typed
intent. The annotation intents include `revisitGuide`, `resolveGuide`,
`reconcileCompanion`, `saveDraft`, `confirm`, `confirmSuggestion`,
`confirmSuggestionDeletion`, `skip`, `previous`,
`forward` and `leave`. Objects drafts carry partial geometry. Overview drafts
and confirmations carry item-scoped changes. Skip accepts the current draft
and releases the lease in one transaction. A committed response includes the
operation and event IDs. Confirmation returns a completion receipt and an independent next-claim
outcome. Advance follows retained forward history before trying a fresh claim.
If acquisition fails, the outcome is `retryLater` and the completion stands.
Replaying the confirmation returns the original receipt with `retryLater` so a
lost response cannot allocate a second lease. Reconcile via `/work/acquire`.

To advance directly, a client can include `nextReservation` with the image ID,
assignment ID and decimal-string generation of its next prefetched lease.
After a successful decision the server can display this unseen reservation
or promote an eligible final Overview within the same workspace, actor, task,
role and pass. The displayed assignment ID determines which reservation, if
any, to remove. Keep the others in their existing order. It runs the normal
display checks and returns the fresh editor in `next.item` with
`displayed: true` for annotation, or in `displayedNext` for review.
For Review with retained forward history, the first decision can also
return the next history visit in `displayedNext` without a reservation hint.
It rechecks the destination and current reviewer eligibility before display.
Retrying a lost approval reply returns the same receipt without another
display. A foreground acquire from the same workspace resumes the eligible
displayed visit, even if its earlier decision removed it from the pending
queue. Only responses with a displayed editor replace a separate display
request. A stale reservation falls back to normal acquisition. A repeated
operation never displays another reservation. Queue choices remain advisory
and can be requested after the combined response.

Acquire and display include the annotation editor, source versions, preview
reference, capabilities, blocked reasons and Previous/forward availability.
Navigation returns the destination lease target. A separate display acknowledges
that the worker actually viewed it. Reaching the history boundary returns
`blocked` with `historyBoundary`. A gated four-state pose save returns
`blocked` with `requiresUpgradedDataset`. A changed revision or reused
operation ID with different inputs returns HTTP 409.

A displayed, unaccepted Objects prediction requires an explicit decision.
`confirmSuggestion` takes the new annotation ID and optional edited geometry.
Storage verifies the signed source retained at display and records the original
prediction with the human revision. `confirmSuggestionDeletion` confirms a
pending deletion without creating an annotation. Skip and draft save preserve
the source for a later decision. The editor lists suppressed boxes separately
with the retained annotation ID. They are read-only.

A displayed migration Overview accepts an empty `confirm` when it reaches the
full-image phase. For imported guides without a conversion selection, the
editor also offers `saveDraft` at this phase, including on a valid history
visit. Send Overview changes with `saveDraft`, `skip` or `confirm`. The optional
`editor.guidePoseIds` lists poses that require an audited exclusion. Their
keypoints are editable, but all three commands reject removing these poses.
Conversion jobs retain their individual discovery and guide commands. The
coordinator checks the current migration digests under the image lock. Clients
calling the dedicated migration confirmation route with a workspace assignment
supply `workspace: { workspaceToken, generation }` with the
decimal-string generation returned by acquisition. Legacy assignments omit
`workspace`.

## Statistics reads for the workspace and leaderboard

`GET /datasets/{dataset_id}/stats/me` supplies the workspace header. Its
`serverDay`, `sampledAt` and half-open UTC window apply to both the personal
confirmed item counts and the separate final workflow counts. It includes both
goals, streak days, credited objects, the next label's multiplier percent and
the focus interval valid at sampling. A missing projection is unavailable.
The day advances on reads even when no events arrive.

The following reads take an optional `datasetId`. Omitting it combines the
currently accessible datasets. Stable user IDs and UTC dates are combined
before computing a streak across accessible datasets. Each read checks current
membership, returns `Cache-Control: no-store`, and includes the scope, server
day, sample time, unit and read policy version. Revalidate on statistics SSE
invalidation, reconnect and UTC rollover. The personal header and scoped reads
report `scoringStatus`. An unknown projection version yields
`unsupportedScoringVersion`: score rankings, score components, displayed
scores, daily tiers and focus are unavailable. Activity counts remain readable.

- `GET /statistics/summary` returns dataset and workflow completion over all
  eligible pairs. Zero eligible pairs yields a null percent. Task and class
  identities remain local. Contributor histories and throughput use separate reads.
- `GET /statistics/rankings` accepts `metric` (score, labeled, reviewed,
  acceptance or streak), `period` (today, week, month, quarter, year or overall)
  or an inclusive UTC `start`, `offset` and `limit` (1–200, default 50).
  `ascending` and `sortByName` select presentation order after rank assignment.
  The podium has up to three slots and an additional tie count independent of
  pagination. Acceptance carries the exact sample, with zero denominator for
  unrated contributors. Score ranking uses signed hundredths.
- `GET /statistics/chart` requires inclusive UTC `start` and `end` spanning up
  to 366 days. An optional `userId` selects one contributor. The response
  includes recorded focus windows by dataset ID in `focusWindows` for the
  requested UTC dates. Each entry carries the actual winner, rule version and
  label boost. If the server cannot interpret a stored focus rule version,
  the request returns HTTP 500 with code `unsupportedFocusRule` and no field errors.
  `data.series.earliestActivityDay` is the earliest UTC date in the selected
  contributor history across the caller's accessible datasets. An explicit
  `datasetId` limits it to that dataset, and `userId` limits it to that
  contributor. It is independent of the requested dates and omitted when
  the selection has no recorded day.
  The series includes totals and the displayed opening score
  before the range, daily and cumulative components, compressed
  score, activity intensity and dataset throughput. Missing dates have zero
  daily activity and retain the preceding cumulative values.

### Review workspace commands

For a review selection, acquire and display return the registered geometry kind,
versioned originals and a review projection. Its target token is the expected
revision for `/work/command`. Operations include their blocked reason, and the
visit identifies the self-review exception. The projection includes the current
decision, draft sequence, proposed changes, migration dispositions and inspection
return reasons. The `versionReceipts` list binds decisions to displayed annotation IDs and versions and includes the reviewer, timestamp and originating pass. Each return identifies its actor, timestamp and originating action.

Reviewers can save changes with `saveReviewDraft`, discard the pending proposal
with `resetItem`, or publish substantive changes with `submitCorrection`.
Overview accepts missing objects as additions. Approval with `approveUnchanged`
requires a clear proposal. Review drafts and annotation Overview drafts discard
edits identical to the original version before checking schema compatibility.
A schema v3 draft can therefore restore an original pose with an absent keypoint.
Saving a changed pose with an explicit absent slot requires a dataset upgrade.
Submitting only unchanged edits returns `noSubstantiveChanges`.
Terminal commands return a `reviewed` receipt with
the next required pass, or null after final approval. Repeating the operation
with the same inputs returns its original receipt. Review visits share the
workspace previous, forward, skip and leave commands. Returning to a self-review exception while independent work is available returns `independentReviewerRequired` before reacquiring the destination. Acquisition reports
`legacyPassRequiresMigration` for an outstanding legacy pass.
