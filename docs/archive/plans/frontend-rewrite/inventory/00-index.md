# Frontend rewrite inventory

This inventory audits the egui frontend and the backend interface it uses, so
the frontend can be rewritten on a mainstream web stack. Fifteen parallel
read-only audits examined the source at `ed05658`. None of them ran a build,
test, browser session or physical-device check, so every defect listed here is
derived from source code and must be reproduced before it is fixed.

This is planning material. Code, tests and the current documents in `docs/`
remain the source of truth for supported behavior.

## Reports

| # | Area | Inventory size | Report |
|---|---|---|---|
| 01 | Authentication, sessions, app shell, setup, build reload, deployment | 39 capabilities (`AUTH-`) | [01](01-auth-session-shell.md) |
| 02 | Datasets, administration, schema, roles, keybindings, ingestion, snapshots | 44 (`ADM-`) | [02](02-datasets-admin.md) |
| 03 | Assignment, work queue, Previous/forward history, submission, prefetch | 36 (`ASN-`) | [03](03-assignment-queue.md) |
| 04 | Canvas and bounding-box annotation, input, stylus, previews | 36 (`CNV-`) | [04](04-canvas-box-annotation.md) |
| 05 | Skeleton annotation, task configuration, task-type extensibility | 36 (`SKL-`) | [05](05-skeleton-and-task-types.md) |
| 06 | Review, corrections, Overview, review history, return to review | 26 (`REV-`) | [06](06-review.md) |
| 07 | Prelabels, server inference, provenance, batch generation | 25 (`PRE-`) | [07](07-prelabels.md) |
| 08 | Guided box-to-skeleton migration, v2 to v3 upgrade visibility | 33 (`MIG-`) | [08](08-migration.md) |
| 09 | Ground-truth import, browser and server sources, plan, recovery | 36 (`IMP-`) | [09](09-import.md) |
| 10 | YOLO detection/pose export, snapshots | 25 (`EXP-`) | [10](10-export-snapshots.md) |
| 11 | Statistics, leaderboard, scoring, streaks | 25 (`STA-`) | [11](11-statistics.md) |
| 12 | Dataset inspector, gallery, admin image catalog | 24 (`INS-`) | [12](12-dataset-inspector.md) |
| 13 | Client state ownership, browser drafts, offline APIs, demo and presets | 25 (`CST-`) | [13](13-client-state-persistence.md) |
| 14 | HTTP API contract: every route, DTO and convention | 109 operations (`API-`), 338 types | [14](14-api-contract.md) |
| 15 | Screens, navigation, design system, accessibility, egui lessons | 45 surfaces (`UX-`) | [15](15-ux-system.md) |

Each report has the same nine sections: summary, feature inventory with
`path:line` evidence, user journeys, backend interface, state and recovery,
contract tests, issues, rewrite recommendations, and open questions.

## Cross-cutting findings

### 1. Workflow policy lives in the UI

The egui client reconstructs facts the server should state. These include
which item is leased, which decisions are available, Previous and forward
history, review eligibility, migration cursors and digests, statistics
aggregation, streaks and rankings. Reports 03, 06, 08, 11 and 13 each
independently recommend the same fix: a server-provided projection of the
current item. That projection would carry the item identity, versioned source
geometry, capabilities, typed blocked reasons, history cursor, preview
reference and an opaque revision. The client would then send typed commands
with an operation ID and an expected revision.

`manual_migration.rs` (3,514 lines) and `review_corrections.rs` are the
clearest cases. Recent bug fixes in this area changed storage and history
projections, not just UI code (`67d365a`, `bc557f1`, `420dcce`, `ed05658`).

### 2. There is no machine-readable contract

The wire types are Rust Serde definitions. Several workflow DTOs are domain
types. Problems that a typed TypeScript client would surface immediately:

- `/images/next` can return an assignment, `null`, or an undocumented
  imbalance reason object. Item prefetch returns `null` for both an empty
  queue and a balance denial (03, 14).
- Authentication and authorization failures, including CSRF, all map to 401
  with one safe string. The client cannot choose a recovery action (01, 03).
- The client method for the OAuth callback expects JSON, but the route
  redirects (14).
- The browser folder upload bypasses the typed facade. Two import routes have
  no client method (14).
- Some DTOs are retained only for history and do not correspond to live
  endpoints, such as the prelabel suggestion routes (07, 14).

Consensus recommendation: Rust wire DTOs first. Generate a checked-in
OpenAPI document and TypeScript bindings, choosing between aide with schemars
and utoipa on one vertical slice. Add stable error codes in a JSON envelope
with `requestId`, discriminated outcomes, and compatibility fixtures.

### 3. Missing revisions and transaction boundaries

| Where | Finding | Report |
|---|---|---|
| Dataset configuration and membership | No revision check, so concurrent admins overwrite each other. One Save can commit partially. | 02 |
| Schema copy | The server copies the current source, not the previewed revision. | 02 |
| Multi-tab work | Leaving the workflow releases leases by actor and selection, including another tab's. | 03 |
| IndexedDB drafts | Garbage collection can delete a draft that another tab just refreshed. | 13 |
| Snapshots | The raw event log and the rebuilt state come from separate reads. | 10 |
| Inspector return | Retrying keeps a stale expected sequence. Refresh is blocked while a reason is entered. | 12 |

### 4. Scalability of browser reads

- Opening the inspector fetches every matching metadata page: 1,000
  requests at 100,000 matches (12).
- Statistics repeatedly downloads full contributor histories and aggregates
  them in the browser (11).
- Snapshot refresh transfers every full manifest (10).
- Each export download verifies the checksum twice, once for HEAD and once
  for GET (10).

The recommended fix is cursor pagination and purpose-specific read models.

### 5. Extending to new task types

Adding a task type touches 13 layers: schema, geometry, wire/replay/offline,
storage and assignment, HTTP and client, editor and admin, drafts, review,
import, export, inference, migration and statistics. The full map is in
[report 05 §8](05-skeleton-and-task-types.md#8-rewrite-recommendations).
Proposals:

- **Backend:** a build-time Rust registry keyed by kind ID and payload
  revision, with separate adapters for import, export and inference. A
  missing adapter disables that operation with a reason.
- **Frontend:** a matching registry of trusted editor tools. Each tool
  implements begin, update, commit and cancel, hit testing, accessible
  descriptions, keyboard commands and a read-only renderer (04, 05).
- **Unknown kinds:** listable and read-only.
- **Validation:** prototype an open polyline and image-level classification
  before committing to a universal canvas contract.
- **Persisted kinds:** a new persisted kind needs an explicit compatibility
  gate, because old binaries use closed enums.

### 6. Ambiguous product semantics

Several terms change meaning depending on context. The new UI should resolve
each one explicitly:

- **Skip:** in the queue it keeps partial work. On one legacy migration path it
  records an exclusion instead (03, 08).
- **Previous:** reopening a displayed visit is different from returning work
  through Inspect (03, 06).
- **Activity units:** confirmed items, credited objects and final workflow
  submissions are different counts. Throughput is a fourth (11).
- **Approve versus correct:** an unchanged approval completes the task. A
  correction starts a fresh review round (06).
- **Reset to hints, and Box deleted for a skeleton:** both are worded in ways
  that misdescribe what happens (07).
- **Connected:** the indicator means a presence poll succeeded (01).

### 7. Testing replacement

Nothing in the new stack directly replaces egui_kittest or the MCP inspector.
The reports recommend four layers:

- headless state tests with a fake clock and controllable response order
- component tests that assert role and accessible name
- MSW scenario fixtures named after the current presets
- Playwright journeys against a disposable real Axum server

The Playwright journeys should cover real cookies, IndexedDB, two tabs,
network loss and a build switch. The existing storage and API tests remain
the parity gates for workflow semantics (13, 15).

### 8. Accessibility and input gaps

- Boxes can't be created or precisely adjusted without a pointer (04).
- Nearby landmarks and handles on tiny boxes can't be distinguished by hit
  testing (04, 05).
- Information shown only on hover needs touch and keyboard equivalents (11, 15).
- No physical stylus device or screen-reader pairing has been verified (04, 15).

Proposed target: WCAG 2.2 AA, plus the stricter product contracts in
`docs/ui-design-guidelines.md`.

## Defects found during the audit (unverified)

Each item needs a reproducing test before it is fixed. Items marked
backend apply regardless of the new frontend.

| ID | Defect | Side | Report |
|---|---|---|---|
| D01 | Export accepts split overrides for images with an unambiguous split, contrary to `docs/export.md`. | backend | 10 |
| D02 | A snapshot's event log and rebuilt state can capture different revisions. | backend | 10 |
| D03 | Resuming a browser import fails once the registered folder exceeds half the file-count cap. | backend | 09 |
| D04 | A chunk upload response with no progress can loop. | client | 09 |
| D05 | Prefetch `null` conflates an empty queue with a balance denial. | API | 03 |
| D06 | Leaving the workflow in one tab can release another tab's reservations. | API | 03 |
| D07 | Concurrent admin edits overwrite each other; a multi-user Save can partially succeed. | API | 02 |
| D08 | Admin draft recovery omits `workflowQueue` and staged membership edits. | client | 02 |
| D09 | Cross-worker pose drafts can confuse unanswered landmarks with deliberate absences. | client and API | 05 |
| D10 | An optional first landmark can't be skipped in ordinary creation. | client | 05 |
| D11 | Cross-tab IndexedDB garbage collection can delete a fresh draft. | client | 13 |
| D12 | A failed initial draft read silently disables later draft protection. | client | 13 |
| D13 | Inspector Refresh is blocked while a return reason is entered; the 100-workflow cap isn't checked client-side. | client | 12 |
| D14 | The OAuth callback client method expects JSON; a missing-object-rejection dispatcher targets a retired write. | client | 14 |
| D15 | Recorded return reasons aren't shown to the next reviewer. | API and UI | 06 |
| D16 | Copy errors: "Box deleted" for skeletons, Objects correction copy, missing disabled-upload explanation. | client | 07, 06, 02 |
| D17 | The Prelabel evidence section of `docs/api.md` describes routes that are absent. `allowReviewerCorrections` is on the wire but has no effect. | docs and API | 07, 14, 06 |
| D18 | The daily-activity endpoint is unused. The header streak uses browser time and a different unit. | API | 01, 11 |
| D19 | The podium truncates ties. The all-datasets streak can contradict the "in this dataset" rule text. | client | 11 |

## Decisions that shape the whole rewrite

The product owner has settled these. The [decision log](../decisions.md) is authoritative and supersedes the recommendations below where they differ, notably on the stack (Svelte), cutover (big-bang), draft migration (none) and realtime (SSE from the start).

Several reports ask these questions. Each has the consensus recommendation.

| ID | Decision | Recommendation | Raised in |
|---|---|---|---|
| F1 | Scope of the first release | Parity first. Defer offline annotation, independent agreement and quorum, swipe review, tutorial images, merge import, masks, local inference, bulk accept, light theme and new locales. Externalize strings and semantic colors now. | 03, 04, 06, 07, 09, 13, 15 |
| F2 | Frontend stack | Build one vertical slice in each shortlisted stack: React, Vue or Svelte with TypeScript and an accessible headless component library. Start the canvas with an HTML image plus SVG overlay, and fall back to Canvas2D or PixiJS if dense scenes need it. | 04, 15 |
| F3 | Contract strategy | Rust DTOs first, generated OpenAPI and TypeScript bindings checked in and diffed in CI, and a versioned HTTP namespace alongside the existing routes until egui retires. | 13, 14 |
| F4 | Deployment origin | Same origin with a configurable API base. Treat cross-site hosting as a separate tested matrix. Configure a history-route fallback in Caddy. | 01, 14, 15 |
| F5 | Draft migration | The new client reads v2 drafts from the egui client on the same origin and preserves the source records until conversion succeeds. | 13, 15 |
| F6 | Multiple tabs | One writing tab per assignment, with explicit takeover. Server-side leases are scoped to a tab workspace token. | 01, 03, 13 |
| F7 | Realtime | Bounded polling first. Add SSE only if measured latency or load warrants it. | 03, 09, 14 |
| F8 | Server-owned work projections | Move eligibility, history, cursors and digests behind the API for queue, review, migration and inspection. | 03, 06, 08, 12 |
| F9 | Task-type registry | Design the registry now. Ship box and skeleton through it, and validate it with polyline and classification prototypes. | 04, 05 |
| F10 | Release coupling | Keep exact frontend and server version matching with the managed reload until a compatibility policy exists. | 01, 14 |
| F11 | Contract audience | Guarantee compatibility for the bundled clients only, and publish a support window before inviting third-party integrations. | 14 |

The remaining area-specific questions, about 80 of them, are in section 9 of
each report and will be settled during the feature walkthrough.

## Proposed walkthrough order

The order follows the user journey, so each discussion builds on the previous
one. The cross-cutting areas (13, 14, 15) close the walkthrough, after which
F1 to F11 are confirmed.

1. 01 Auth, session, shell
2. 02 Datasets and administration
3. 03 Assignment and work queue
4. 04 Canvas and boxes
5. 05 Skeletons and task types
6. 07 Prelabels
7. 06 Review
8. 08 Migration
9. 12 Inspector
10. 11 Statistics
11. 09 Import
12. 10 Export and snapshots
13. 13 Client state
14. 14 API contract
15. 15 UX system

For each area, the walkthrough decides keep, change or drop for every
capability ID and answers that report's section 9. Decisions are recorded in
`../decisions.md`.
