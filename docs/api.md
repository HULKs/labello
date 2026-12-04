# HTTP API contract

This is the current route, access, transport, and error contract. The API is an
internal contract between the bundled Labello clients and server. It has no URL
version prefix and does not promise compatibility for independent external
clients. Coordinate contract changes across `labello-client`, `labello-api`,
all UI callers, and tests. Route tables follow the router and handler tests;
update them with route, role, header, limit, or response changes.

## Representation sources

JSON field names and enum wire values are defined by:

- `crates/labello-client/src/dto/` for access, workflow, media, and offline
  request/response DTOs;
- `crates/labello-client/src/import.rs` for import and migration DTOs;
- `crates/labello-client/src/export.rs` for export DTOs; and
- versioned `labello-domain` types for persisted workflow, dataset, snapshot,
  and offline artifacts.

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
| `GET /keybindings/legacy` | Session, own account; any role in source dataset | No input → saved `LegacyKeybindings[]` for explicit migration; empty after a global save; `Cache-Control: no-store` |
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
| `POST /datasets/{dataset_id}/ingest` | Data admin | No body → `IngestReport` |
| `POST /datasets/{dataset_id}/ingest-jobs` | Data admin | No body → `IngestJob` |
| `GET /datasets/{dataset_id}/ingest-jobs/{job_id}` | Data admin | No input → `IngestJob` for the same dataset |
| `POST /datasets/{dataset_id}/uploads` | Data admin | `multipart/form-data`, `root` and `ingest` query → `IngestReport` |
| `GET /datasets/{dataset_id}/snapshots` | Data admin | No input → `DatasetSnapshot[]` |
| `POST /datasets/{dataset_id}/snapshots` | Data admin | No body → `DatasetSnapshot` |
| `GET /datasets/{dataset_id}/snapshots/{snapshot_id}/files/{*file_path}` | Data admin | No input → attachment bytes listed by the snapshot manifest |
| `GET /datasets/{dataset_id}/tasks` | Any role | No input → `TaskDefinition[]` |
| `POST /datasets/{dataset_id}/tasks` | Data admin | `TaskDefinition` → `TaskDefinition` |
| `GET /datasets/{dataset_id}/prelabels` | Any role | No input → `PrelabelConfig[]` |
| `POST /datasets/{dataset_id}/prelabels` | Data admin | `PrelabelConfig` → `PrelabelConfig` |
| `GET /datasets/{dataset_id}/images` | Any role | `ImageExplorerQuery` → `ImageExplorerPage` |
| `GET /datasets/{dataset_id}/stats` | Any role | No input → `DatasetStats` |
| `GET /datasets/{dataset_id}/stats/me` | Any role | No user selector → `CurrentUserActivity` for the authenticated account and server UTC day; `Cache-Control: no-store` |
| `GET /datasets/{dataset_id}/keybindings` | Any role | Compatibility alias for the authenticated user's global `KeybindingSet` |
| `PUT /datasets/{dataset_id}/keybindings` | Any role, same user | Compatibility alias saving the global `KeybindingSet` |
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

Global shortcut saving needs no dataset membership. Before the first global save,
the legacy route lists only the user's saved bindings in currently authorized
datasets. The UI offers an explicit source selection or saving new settings;
GET never chooses one dataset's preferences or overwrites old files. Supported
legacy records normalize through the existing storage migration. Once saved,
the global value wins on every route; see [persistence](persistence.md).

Optional `DatasetStats.contributors` maps user IDs to `displayName`, optional
`githubUserId` for avatars, and chronological UTC `history` rows containing
`day`, `labeled`, `reviewed`, `accepted`, and `rejected`. An empty map means no
activity; an absent field means contributor statistics are unavailable.

`DatasetStats.scoringVersion = 1` advertises contribution scoring. Each history
row adds a defaultable `score` object: `labels` is a count, and `labeling`,
`reviewing`, `deductions`, and `corrections` are integer hundredths of a point.
Net points are labeling + reviewing + corrections - deductions. The optional
`scoringFocus` contains `startsAt`, `endsAt`, and a nullable winning `taskId`.
Its `ruleVersion` identifies backlog selection (1) or marginal yield (2).
Labels in the winning task earn the recorded `boostPercent` (25). The focus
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

The client uses a ten-second request timeout, validates the two-field DTO and
rejects responses over 1024 bytes. The response must not expose readiness,
configuration, authentication state, paths, or other server details.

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

Presence reads never claim, renew or release leases. Closing a browser does not
release its leases automatically; the existing lease-expiry policy applies.

## Current-user daily activity

`CurrentUserActivity` identifies `datasetId`, authenticated `userId`, the inclusive
UTC `window.start`, exclusive `window.end`, server `sampledAt`, and two integer
counts: `annotationTasksSubmitted` and `finalTaskReviews`. The route has no
client-selected user or time window. It requires a current dataset role and
returns a fixed-size aggregate, never another user's history. A scan crossing
midnight retries once for the new day, then returns a retryable error if the
window changes again. The HTTP client
uses the existing 20-second statistics timeout and credentialed session.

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
| `POST /datasets/{dataset_id}/work-items/claim` | Annotator or reviewer for requested kind | `ClaimWorkflowRequest { selection: { taskId, kind, variant }, prefetch, excluded }` → `Assignment?`; variant is `objects` or `overview` |
| `GET /datasets/{dataset_id}/work-items/availability` | Requested kind authorized by storage | `kind` query → `WorkflowAvailability[]`, including each variant's split flag and blocking reason |
| `POST /datasets/{dataset_id}/work-items/display` | Exact active item owner | `AssignmentActionRequest` → `ImageState`; records durable seen state and renews the lease |
| `POST /datasets/{dataset_id}/work-items/draft` | Exact active displayed item owner | `SaveWorkflowDraftRequest { assignment, geometry, expectedSequence }`, or `{ assignment, edits: { changes, reason }, expectedSequence }` → `ImageState`; geometry is an annotation Objects draft, edits are annotation Overview or reviewer proposals |
| `GET /datasets/{dataset_id}/work-items/history` | Requested kind authorized by storage | `taskId`, `kind`, `variant` query → newest-first `WorkflowHistoryEntry[]` within the configured window |
| `POST /datasets/{dataset_id}/work-items/reopen` | Owner of an eligible history visit | `AssignmentActionRequest` → renewed or reacquired `Assignment` |
| `POST /datasets/{dataset_id}/work-items/leave` | Requested kind authorized by storage | `WorkflowSelection` → success; releases the caller's matching reservations |
| `GET /datasets/{dataset_id}/assignments/availability` | Session; requested kind authorized by storage | `AssignmentAvailabilityRequest` query → `AssignmentAvailability` |
| `POST /datasets/{dataset_id}/images/next` | Session; requested kind authorized by storage | `AssignNextRequest` → `Assignment?` |
| `POST /datasets/{dataset_id}/images/{image_id}/assignments/revalidate` | Owner of exact active assignment | `AssignmentActionRequest` → `AssignmentRevalidation?` |
| `POST /datasets/{dataset_id}/assignments/release` | Assigned actor | `AssignmentActionRequest` → `Assignment` |
| `POST /datasets/{dataset_id}/assignments/complete` | Assigned annotator | `AssignmentActionRequest` → `Assignment` |
| `POST /datasets/{dataset_id}/assignments/reopen` | Owner of exact prior annotation or eligible review assignment | `AssignmentActionRequest` → `Assignment` |
| `GET /datasets/{dataset_id}/images/{image_id}` | Any role | No input → `ImageState`. For staged mixed histories the response includes the replayed v4 pose history. |
| `GET /datasets/{dataset_id}/images/{image_id}/review-submitters` | Any role | No input → `ReviewSubmitter[]`: image/task/user IDs and optional public GitHub login/account ID for current review-round authors (migration confirmation author if no round exists); no private account fields or history mutation |
| `GET /datasets/{dataset_id}/images/{image_id}/reasons` | Any role | No input → `WorkflowReasonEntry[]`; see [saved reasons](#saved-workflow-reasons) |
| `POST /datasets/{dataset_id}/images/{image_id}/return-to-review` | Reviewer or data admin | `ReturnToReviewRequest` → `ImageState`; exact sequence, atomic selected workflows |
| `GET /datasets/{dataset_id}/images/{image_id}/record` | Any role | No input → `ImageRecord` |
| `GET /datasets/{dataset_id}/images/{image_id}/file` | Any role | No input → original image bytes and stored media type |
| `GET /datasets/{dataset_id}/images/{image_id}/preview` | Any role | `max` query clamped to 256–4096 → raw RGBA bytes (`application/octet-stream`) plus `x-image-width` and `x-image-height`; bounded legacy fallback |
| `GET /datasets/{dataset_id}/images/{image_id}/encoded-preview` | Any role | `profile=standard_v1` (default), `data_saver_v1` or `thumbnail_v1` → bounded `image/webp`, `x-image-width`, `x-image-height`, `x-original-width`, `x-original-height`, `x-preview-profile` |
| `GET /datasets/{dataset_id}/images/{image_id}/detail` | Any role | Explicit bounded original-detail display; original encoded bytes and decoder-format MIME, `private, no-store` |
| `POST /datasets/{dataset_id}/images/{image_id}/events` | Assigned annotator; role also derived from allowed payload | `AssignmentActionRequest` query plus `AppendEventRequest` → `EventLogEntry` |
| `POST /datasets/{dataset_id}/images/{image_id}/annotation-batch` | Assigned annotator | `AssignmentActionRequest` query plus `AnnotationBatchRequest` → `ImageState` |
| `POST /datasets/{dataset_id}/images/{image_id}/admin/events` | Data admin | `AppendEventRequest` with permitted repair payload → `EventLogEntry` |
| `POST /datasets/{dataset_id}/images/{image_id}/rebuild` | Any role | No body → replayed `ImageState` |
| `POST /datasets/{dataset_id}/images/{image_id}/reviews` | Assigned reviewer | `AssignmentActionRequest` query plus `ReviewRecord` → `ImageState` |
| `POST /datasets/{dataset_id}/images/{image_id}/missing-object-rejections` | Reviewer; retired command | Returns 400; historical evidence remains readable |
| `POST /datasets/{dataset_id}/images/{image_id}/review-revisions` | Owner of active decision-revision lease; reviewer role | `AssignmentActionRequest` query plus `ReviewRevisionCommit` → `ImageState` |
| `POST /datasets/{dataset_id}/images/{image_id}/review-corrections` | Assigned reviewer, including revision owner | `AssignmentActionRequest` query plus `ReviewCorrectionSubmission` → `ImageState` |
| `POST /datasets/{dataset_id}/images/{image_id}/corrections` | Assigned reviewer | `AssignmentActionRequest` query plus `CorrectionRequest` → `EventLogEntry` |
| `GET /datasets/{dataset_id}/offline-bundle` | Annotator | `OfflineBundleRequest` query → `OfflineBundle` |
| `POST /datasets/{dataset_id}/offline-sync` | Annotator; same authenticated user and dataset | versioned `OfflineSyncRequest` → `OfflineSyncResult` |

Work-item geometry and edit drafts are provisional; neither confirms work nor awards
points. Edit proposals contain at most 10000 typed changes and 2000 bytes of reason.
The sequence is compare-and-swap across reassignments; an exact retry is idempotent.
Item-aware annotation batches and review/correction commands enforce the captured
object or Overview scope. Raw event ingress cannot manufacture workflow events.

Per-user inference, retained-hint discovery, generation polling, browser-result
certification and model-byte routes have been removed. Their paths return 404.
Administrator configuration and generation routes remain available. New/changed
task bindings permit at most one prelabel configuration; unchanged legacy lists
remain readable. Preparation is server-owned and includes both boxes and poses.

The assignment ID, image ID, task ID, actor, kind, current sequence, and live
state are validated at the transaction boundary. Possessing an ID is not
authorization.

Claims use completion order for both foreground work and prefetch.
`AssignNextRequest.prefetch` defaults to false and cannot be combined with
`assignmentId` reclaim. `excludedImageIds` accepts up to 202 distinct IDs.
An unavailable legacy image claim returns null. Availability includes
`queue.size` and `queue.eligibleAssignments`, the caller's current eligible
reservation IDs. See [Assignment](assignment.md#completion-balance).

Review reopening and replacement follow the strict
[queue history contract](assignment.md#previous-skip-and-partial-work).
`ReviewRevisionCommit` contains `reviews`, from 1 to 10001 `ReviewRecord` values.
Each record must belong to the caller, have a unique ID and captured exact target,
and contain at most 2000 bytes of comment. The final record is the task or
migration-confirmation decision. Approval must include every captured target
without a rejected object. Foreign actors or missing reviewer authority return
401. Invalid syntax or assignment-kind input returns 400; changed context,
expired ownership, malformed replacement targets, and conflicting retries return
409. Ordinary review commands cannot mutate a task held by an exclusive revision
lease. Its owner may submit corrections through `review-corrections`.

`Workflow`, `ReviewAssignmentOpened`, `ReviewAssignmentFinished`, and
`ReviewRevisionCommitted`, `ReviewCorrectionSubmitted`, and `MissingObjectEvidenceRecorded` are server-owned events. Raw event, annotation batch,
admin repair, and offline sync ingress cannot publish them. Clients submit
commands to the dedicated endpoints and never choose superseded review IDs.

`ReviewCorrectionSubmission` contains `correctionId`, captured `round`,
`targetFingerprint`, 1–10000 `changes`, and optional `reason` (at most 2000 bytes).
Changes are tagged `edit`, `add`, `remove`, or `migration_object` and use snake-case
variant fields: exact `annotation_id`/`expected_version`, new `class_id` and
`geometry`, or `object_group_id`/`expected_disposition_version` with a `replacement`
(`skeleton` or `exclude`). The server supplies reviewer attribution and provenance.
It rejects empty or unchanged corrections, invalid geometry and identifiers,
stale targets, foreign ownership, and conflicting retries. The full batch,
rejection of the old round, assignment completion and fresh submitted round are
atomic. An identical retry does not append events. Saving does not finalize work.

`corrections` is a compatibility adapter for one geometry edit; it now returns
the `ReviewCorrectionSubmitted` receipt event and has the same fresh-round semantics.
The `allowReviewerCorrections` flag no longer disables corrections. Ordinary,
migration and revision commands reject decision-only rejection. Final approval
requires approval of every current object by this reviewer.

`missing-object-rejections` is retired and rejects writes. Nonempty
`ReviewRevisionCommit.missingObjects` is rejected as well. Historical evidence
remains in `ImageState`, snapshots and event replay. Raw event and admin repair
commands cannot bypass substantive-correction requirements with `ReviewRecorded`
rejections.

### Assignment availability reasons

The `workflows` entries cover the requested kind and every authorized related kind,
so cached view changes retain Objects/Overview eligibility. Each entry includes
its kind in `selection`.

`AssignmentAvailability` and each authorized `related` entry retain their
`tasks` map of task IDs to booleans. An additive `reasons` map contains a bounded
reason code for each unavailable task and no entries for available tasks. Older
responses without this map remain readable; missing or unknown codes display a
generic unavailable explanation. The codes are `balance_limit`, `review_disabled`,
`empty_dataset`, `annotation_finished`, `nothing_awaiting_review`,
`claimed_by_others`, `review_revision`, `import_excluded`, `review_finalized`,
and `unavailable`.

Task-level configuration restrictions take precedence. The legacy balance code is reserved. Otherwise,
any eligible image makes the task available. A specific image-level reason is
reported only when all images have the same first restriction under the claim
policy; mixed results use `unavailable`. Submitted and completed work needs no
further annotation. Completed review work uses `review_finalized`; pending,
in-progress and correction work uses `nothing_awaiting_review`. Availability is
advisory and does not reserve work. Reasons share the same role checks, bounded
scan, cache lifetime, and mutation invalidation as the boolean result. No actor,
image, annotation, or import-source details are exposed by these codes.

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

`ImageApi::get_encoded_image_preview` returns `EncodedImagePreview`, separate
from `ImagePreview::rgba`. HTTP clients bound streaming response bytes and
validate MIME/profile/metadata and check encoded WebP dimensions before pixel
allocation. Native clients use the bounded Rust WebP decoder. The browser UI
uses asynchronous `createImageBitmap` decoding and an offscreen canvas, checks
the decoded dimensions and RGBA length, and closes the bitmap after copying its
pixels. This keeps prefetch decoding from blocking browser input. Browser decode
errors use bounded messages without decoder details. The UI always requests
Data Saver v1 for working-image loads, reloads, retries and prefetch. Generation, transfer and decode errors propagate without
requesting Standard, legacy RGBA or original bytes. The encoded route retains
its Standard v1 default for API callers that omit the profile. Image assignment,
annotation geometry and draft state are independent of the representation.
Existing request/auth/workspace epochs reject stale image replies and clear account-scoped texture/prefetch state.

### Explicit original detail

`ImageApi::get_original_detail` and `GET .../detail` remain explicit API
capabilities; the working UI does not call them or expose an original-detail
action. Ordinary original-file download keeps its existing separate contract.
Detail reads share preview source-byte, pixel, decoder-header/allocation
and worker limits, secure source opening/hash verification, and final
session/role/index checks. They return original source bytes without a derived
cache entry. The client bounds streaming bytes to 64 MiB and decoding to
32 million original pixels / 256 MiB decoder allocation, checks declared MIME
and authoritative original dimensions, and applies no EXIF/ICC transform. Larger
server configuration limits do not raise these browser detail limits.

Every working-image load and prefetch uses the encoded Data Saver v1 route.
Saved browser quality preferences are ignored; preview failure never chooses
original detail. Aborting superseded image transfers does not abort assignment
claims: their replies must still be received so obsolete reservations can be released. Server workers already
started retain their configured bounds through completion/cleanup.

## Manual migration routes

Every route requires a valid session, exact owned assignment, the role shown,
and exactly one `idempotency-key` containing 1–200 visible ASCII characters
other than comma or semicolon. Responses are
`ManualMigrationCommandResult`.

| Method and path | Role | Request |
| --- | --- | --- |
| `POST /datasets/{dataset_id}/images/{image_id}/migration/skeleton` | Annotator | `SaveMigrationSkeletonRequest` |
| `POST /datasets/{dataset_id}/images/{image_id}/migration/skeletons` | Annotator | `AddMigrationSkeletonRequest` |
| `POST /datasets/{dataset_id}/images/{image_id}/migration/skeletons/edit` | Annotator | `EditMigrationSkeletonRequest` |
| `POST /datasets/{dataset_id}/images/{image_id}/migration/skeletons/delete` | Annotator | `DeleteMigrationSkeletonRequest` |
| `POST /datasets/{dataset_id}/images/{image_id}/migration/skeletons/reconcile` | Annotator | `ReconcileMigrationCompanionRequest` |
| `POST /datasets/{dataset_id}/images/{image_id}/migration/exclude` | Annotator | `ExcludeMigrationTargetRequest` |
| `POST /datasets/{dataset_id}/images/{image_id}/migration/reopen` | Annotator | `ReopenMigrationTargetRequest` |
| `POST /datasets/{dataset_id}/images/{image_id}/migration/revisit` | Annotator | `RevisitMigrationTargetRequest` |
| `POST /datasets/{dataset_id}/images/{image_id}/migration/passes` | Annotator | `StartMigrationPassRequest` |
| `POST /datasets/{dataset_id}/images/{image_id}/migration/keep` | Annotator | `KeepMigrationTargetRequest` |
| `POST /datasets/{dataset_id}/images/{image_id}/migration/confirm` | Annotator | `ConfirmMigrationRequest` |
| `POST /datasets/{dataset_id}/images/{image_id}/migration/review` | Reviewer | `ReviewMigrationRequest` |

Adding, editing, or removing a missing-object skeleton is allowed only at the
full-image cursor. Edit and delete requests identify an active, native,
group-less skeleton for the selected migration task and supply its exact
expected version; stale or non-migration annotations are rejected.

New save, add, and edit requests must contain at least one visible or hidden
keypoint with coordinates. A skeleton containing only absent keypoints returns
HTTP 400 with the safe invalid-assignment message
`manual migration skeleton requires at least one positioned keypoint`.
Idempotent replay is checked first, so an identical retry of a successfully
recorded historical all-absent command still replays without appending events.

Each newly discovered skeleton is saved with one ordinary bounding box in the
configured guide task, in the same per-image event transaction. The box bounds
include positioned visible and hidden keypoints and span at least 15% of each
image dimension, retaining a one-original-pixel floor per axis for tiny images.
Expansion is centered on the keypoint bounds and shifted inside the image at
edges and corners. This derivation rule also applies to automatic regeneration
and explicit reconciliation, not to independent human box edits. Existing
persisted geometry is not resized when loaded or replayed. The server chooses its task, class and stable
identity;
clients cannot supply another guide task. The guide task enters `needs_correction`
with its terminal outcome cleared. Existing history and review records remain.

Still-derived companions follow skeleton edits and deletion. An independent box
edit or review, active guide-task assignment, stale version, or changed guide
configuration rejects the whole operation. Explicit reconciliation requires the
same active migration annotation assignment and full-image cursor. Its request
contains `assignmentId`, `passId`, `taskId`, `annotationId`, `expectedVersion`,
and nullable `expectedBoxVersion`. A missing box uses null; regenerating an
existing box requires its exact current version. Reconciliation creates or
regenerates one box from the saved skeleton and returns the ordinary migration
command result. Identical command retries do not append or duplicate objects.

Historical reconciliation requires an active group-less native skeleton with a
recorded full-image discovery creation event. Ordinary skeletons without that
provenance, coordinate-less skeletons, inconsistent links and competing work
remain unresolved with an actionable conflict. Each committed link is a durable
unit of progress: after interruption, inspect current links and reconcile the
remaining objects. Reads never perform reconciliation.

Migration review defaults to canonical dispositions, then every active discovered
skeleton in annotation-ID order, then the full-image confirmation. Individual
items may be approved in any order under the exact active review assignment,
binding their current disposition or skeleton version. This permits approval of
a later unchanged item while an earlier correction remains local until overview
submission. Final confirmation still requires this reviewer to have approved
every current item in the current submission round. A discovered
review target is `{ "targetType": "discovered", "annotationId": "…", "version": 1 }`;
it binds the exact current skeleton version. A rejected discovery must receive
a new version or be removed before submission. Companion boxes retain the
ordinary guide-task review flow and are never approved by migration review.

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
jobs too. Transport DTOs live in `labello-client/src/export.rs`.

| Route | Request and response |
| --- | --- |
| `GET /datasets/{dataset_id}/exports/capabilities` | `ExportCapabilities` |
| `GET /datasets/{dataset_id}/exports` | Retained `ExportJob[]` |
| `POST /datasets/{dataset_id}/exports` | `ExportOptions` → capturing `ExportJob` |
| `GET /datasets/{dataset_id}/exports/{job_id}` | Current `ExportJob` |
| `POST /datasets/{dataset_id}/exports/{job_id}/start` | Ready job → building job |
| `POST /datasets/{dataset_id}/exports/{job_id}/cancel` | Cancellation state |
| `GET /datasets/{dataset_id}/exports/{job_id}/download` | Verified streamed ZIP attachment |
| `HEAD /datasets/{dataset_id}/exports/{job_id}/download` | Checks authorization, artifact availability, length and configured byte limit |

Options include profile, task/class identities, a nonempty `splits` filter, a
required fallback split, and optional per-image split choices. Omitting `splits`
preserves the previous all-splits behavior. Capabilities advertise absent size
quotas as `null`; explicitly configured numeric limits remain supported. A completed archive above the current archive byte limit returns 413 with code
`archiveTooLarge` and no field errors. Completed downloads send `application/zip`,
a safe generated filename, content length, `private, no-store`, and `nosniff`.
GET and HEAD return a quoted archive digest as the ETag. A matching
`If-None-Match` yields a bodyless 304 after the checks for that method.
Download checks authorization again after checksum I/O. The browser client
uses HEAD before returning the attachment URL and does not buffer the archive.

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

`AnnotationBatchRequest.prelabelAcceptances` maps new annotation IDs to exact
signed evidence. The server verifies it, constructs immutable prelabel origin,
and writes a human accepted/edited revision through the existing assignment
transaction. Raw client provenance cannot substitute for evidence. Historical
prelabel revision sources remain readable. See [Model prelabels](prelabels.md)
for binding, reset, trust, resource limits, and failure behavior.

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

The server provides three authenticated JSON POST operations. The bundled egui client
uses the legacy workflow routes. Each command requires dataset annotator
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
| `/work/queue-choices` | Submit the workspace selection for annotation or review. Returns ranked workflows, leading pass, unreserved image and last-workflow counts, downstream review demand, estimated yield, an optional switch, exhaustion and the account continuation preference. Set `stayHere` to dismiss at an item boundary. This command never claims. |
| `/work/acquire` | Select a dataset, task, annotation or review, and Objects or Overview. Foreground and prefetch share the four acquisition outcomes. A claimed projection includes the source, revision, writable flag and decimal-string generation. Repeat a lost claim with the same selection and exclusions. |
| `/work/display` | Acknowledge display of an exact writable generation and renew its lease. Acquire provides the read-only view for sibling tabs. |
| `/work/takeover` | Submit the observed generation for an active assignment owned by the same user. Use the returned assignment ID and generation for subsequent commands. |
| `/work/confirm` | Confirm a displayed bounding-box Objects annotation with its revision and operation ID. Keep the operation ID across retries, including after a lost response. |
| `/work/skip`, `/work/release` | Release the exact generation. Skip retains persisted partial work. Include the skipped assignment ID in the next claim's exclusions to prefer a different item. |
| `/work/leave` | Release this workspace's original reservations for the selection, including unacknowledged claims. Include the assignment IDs and generations obtained through takeover in the optional `transferred` map. Stale generations leave the successor's work active. |

The transitional dataset work-item claim and leave routes also honor a supplied
workspace token. Tokenless egui callers retain access to their legacy leases.
Use the workspace routes for generation-aware commands and read-only claims.

### Annotation workspace commands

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
full-image phase. The coordinator checks the current migration digests under the
image lock. Clients calling the dedicated migration confirmation route with a
workspace assignment supply `workspace: { workspaceToken, generation }` with the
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
