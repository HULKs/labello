# Frontend rewrite decisions

This log records product-owner decisions taken during the rewrite walkthrough.
The [inventory](inventory/00-index.md) holds the evidence. Capability IDs
such as `AUTH-07` refer to the inventory reports.

## Foundational decisions

| ID | Decision | Consequences |
|---|---|---|
| F1 | **Parity first.** The first release reimplements current behavior, including fixes for the defects found in the audit. All new features are deferred. | Deferred: offline annotation, independent agreement and quorum, swipe review, tutorial images, merge import, masks, browser inference, bulk accept, light theme and new locales. Product strings and semantic colors are externalized from the start. |
| F2 | **Svelte with TypeScript.** | Svelte 5 + TypeScript + Vite. Bits UI is the accessible primitive candidate. The canvas tool choice (SVG overlay, Canvas2D or Pixi) is settled during the canvas walkthrough. |
| F3 | **The contract is generated from Rust.** | Dedicated Rust wire DTOs, separate from domain types. A generated, checked-in OpenAPI document and TypeScript client, diffed in CI. Choose aide with schemars or utoipa on one vertical slice. Stable error codes in a JSON envelope with `requestId`. Discriminated outcomes instead of nullable or overloaded responses. |
| F4 | **Same origin.** | Caddy serves the static bundle and `/api` on one origin, with a fallback to the HTML entry for history routes. Cross-site hosting is out of scope. |
| C1 | **Big-bang cutover.** | The API may change freely. No versioned HTTP namespace and no coexistence period. At cutover the egui UI (`labello-ui`), `labello-wasm`, the egui MCP inspector, the Rust demo implementations and the inspector presets are deleted, along with every route the new client does not use. Persisted data compatibility (schema v3, v2 reader, events) is unaffected. |
| F5 | **No egui draft migration.** | Users submit or discard their drafts before the switch. The new client starts with a fresh IndexedDB schema of its own. Cutover communication and a maintenance window are part of the release plan. |
| F6 | **One writing tab per assignment.** | Leases are scoped to a per-tab workspace token. Other tabs show the work read-only with an explicit "Take over". Leaving releases only the leaving tab's leases. Draft writes and garbage collection are revision-checked. Actor history is shared. |
| F7 | **SSE from the start.** | One authenticated server-sent-events stream per browser session. It carries invalidations (queue availability, presence, statistics) and job progress (import, export, prelabel, ingest). Polling remains the fallback after a disconnect, and reads are revalidated after reconnect. Caddy must stream without buffering. The stream defines what "Connected" means in the shell. |
| F8 | **Server-owned work-item projections.** | Claim and display return one projection containing item identity, versioned source geometry, capabilities, typed blocked reasons, history cursor and an opaque revision. The client sends typed commands with an operation ID and an expected revision. This applies to the queue, review, migration and inspection. The client no longer reconstructs eligibility, history, cursors or digests. |
| F9 | **Task-type registry now, box and skeleton only.** | A backend kind registry (config, geometry and draft schemas, validators, per-kind import, export and inference adapters, capability manifest) and a frontend editor-tool registry. Polyline and image classification are design probes only and are not shipped. Unknown kinds are listable and read-only. |
| F10 | **Releases ship in lockstep.** | Frontend and server form one release. The managed reload on version mismatch is kept (`AUTH-32`). |
| F11 | **The API is internal.** | It is guaranteed only for the bundled client. There are no third-party compatibility promises. |
| T1 | **Vitest, MSW and Playwright.** | Vitest for unit and component tests. MSW scenario fixtures named after the current presets. Playwright end-to-end tests against a disposable real Axum server, including two-tab, network-loss, session-change and build-switch cases. The storage and API Rust tests remain the parity gates for workflow semantics. |

## UX principles

| ID | Principle |
|---|---|
| U1 | **No pipeline concepts in the interface.** Administrative operations, including dataset creation, import, export and prediction generation, are each one configuration panel. The panel validates responsively as the user edits and fills in or suggests obvious values such as paths, class and keypoint mappings, splits and defaults. It ends in a single action button: "Create dataset", "Import dataset", "Export", "Generate predictions". Internal stages (preflight, plan, plan hash, capture, build, publication) remain server mechanics. They run automatically, for example as a debounced dry run on each change, and only their results appear in the panel: inline errors and warnings, counts, consequences and progress. Labels use the user's vocabulary, never stage names. Any irreversible or lossy consequence is stated inline next to the action, not as a separate wizard step. |

## Area decisions

Each area records keep, change or drop per capability and answers that
report's open questions.

### 01 Auth, sessions and app shell

All capabilities are kept for parity except the changes and drops below.

| Capability | Decision |
|---|---|
| AUTH-07 first GitHub login enrollment | **Change.** A server configuration setting chooses between auto-enrolling the user as Annotator on readable datasets (the current behavior and the default for existing installations) and invitation-only, where the user gets no roles until granted. Requires a configuration, documentation and test update. |
| AUTH-21 presence | **Change.** Show only lease holders in datasets where the viewer is a member. Dataset names and users outside the viewer's grants are no longer disclosed. This is a backend change to the presence projection. |
| AUTH-24/25 streak flame | **Change.** Keep the confirmed-item semantics and goals. Compute them on the server: a small endpoint returns the server UTC day, today's count, goals, streak length and freshness, and is pushed through SSE. It replaces the unused daily-activity endpoint. The browser no longer downloads contributor history for the header. |
| AUTH-02/04 API server URL | **Drop.** No Advanced connection field, Reconnect or `?api=` override. Always same origin. Development uses the Vite dev-server proxy. |
| AUTH-02 legacy queue-size override, `?dataset=` hint | **Drop.** Superseded by URL routes such as `/datasets/:id/annotate`. |
| AUTH-35 legacy offline shortcut | **Drop.** |
| AUTH-08 local development login | **Keep, development only.** Shown only when the server advertises it on loopback. |
| AUTH-23 connection indicator | **Change.** "Connected" means the SSE stream is connected. Save and storage state stay separate. |
| Session changes across tabs | **Change.** Tabs broadcast session changes (BroadcastChannel, plus the SSE stream closing). Sibling tabs revalidate immediately and show a signed-out or different-account screen. Unsaved drafts are kept under their original owner. |
| 401 denial merging | **Change, under F3.** Distinct codes for unauthenticated, session expired, forbidden and CSRF, so the client can choose the right recovery. |
| AUTH-34/39 deployment and startup | **Change, under F2 and F4.** A Svelte bundle served by Caddy, with a history-route fallback and unbuffered SSE. Hashed immutable assets and the maintenance 503 are kept. |
| AUTH-26 legacy dataset shortcut chooser | **Drop.** See ADM-34. |
| AUTH-29 theme | **Keep dark only (F1).** Use semantic color tokens so a light theme can be added later. |

### 02 Datasets and administration

All capabilities are kept for parity except the changes and drops below.

| Capability | Decision |
|---|---|
| ADM-08, D07 Save | **Change.** One atomic server transaction covers configuration and membership, carrying the expected dataset revision. On conflict, the client shows a field-level diff with reapply and discard. This replaces several independent commits that can partly succeed. Self and last-admin rules are kept. |
| ADM-05/06 schema copy | **Change.** The preview returns a source revision. Creation is pinned to it and fails with "Source changed, preview again" if the source has moved on. |
| ADM-20 validation | **Change, under F3.** The server returns structured field errors (code, field path, parameters) and is authoritative. The client repeats simple checks (empty, ID syntax, range, color) for instant feedback. Message text lives in the client string catalog, keyed by code. |
| ADM-33/34 legacy dataset keybindings | **Drop.** Legacy per-dataset binding files are ignored, and the dataset keybinding routes and the chooser are removed. Users keep their saved account-global bindings or the defaults. Persisted legacy files are left on disk untouched. Update `docs/persistence.md`, `docs/api.md` and `docs/configuration.md` accordingly. No per-dataset defaults. |
| ADM-36, D08 admin draft recovery | **Change.** Recover every staged field, including permissions and `workflowQueue`. On reopen, show the proposed changes and recheck authorization and the baseline revision when the user accepts. |
| ADM-18 tutorial example images | **Change. An exception to F1 parity.** Implement rendering: the server serves validated, dataset-owned example images under dataset root containment to members, through an authorized media route. The tutorial overlay shows them, and a missing reference is shown as unavailable individually. Remove the guardrail in `README.md#current-limitations` when this ships. |
| ADM-27/28 upload and ingest progress | **Change, under F7.** Ingest progress and completion arrive through SSE. Progress and affected counts are shown independently of the active admin page. |
| ADM-17 `allowReviewerCorrections` | **Drop** from the wire, since it has no effect. Existing configuration files that contain it are still read. |
| Copy defects | **Fix.** The disabled-upload explanation names the actual cause (unsaved permissions or unsaved configuration). The People lock tooltip names the actual cause (self, last admin or operation in progress). |
| ADM-23 balance, ADM-31/32 snapshots | **Keep (F1).** Balance stays per enabled task. Snapshots are download-only; area 10 refines them. |

### 03 Assignment, work queue and navigation

All capabilities are kept for parity except the changes and drops below.

| Capability | Decision |
|---|---|
| Acquisition protocol | **Change, under F8.** The acquisition response carries item identity, editor projection, history cursor, preview reference, capabilities and typed blocked reasons. A separate display acknowledgement covers speculatively fetched work. Submit and advance is one logical command with an idempotent completion receipt. If acquiring the next item fails, the completion is never rolled back or double-scored. |
| D05 claim outcomes | **Fix, under F3.** Foreground claims and prefetch return the same discriminated outcome: `claimed`, `empty`, `blocked(reason)` or `retryLater`. |
| D06 multi-tab leave | **Fix, under F6.** Leases are scoped to a tab workspace token, and leaving targets only that token. Durable submission operation IDs are used. |
| ASN-12 queue and prefetch | **Keep.** The client keeps a bounded speculative queue sized by the dataset settings. Availability changes arrive through SSE (F7), with periodic reconciliation as a fallback. Lease cleanup after a lost response is kept. |
| ASN-04 queue exhaustion | **Change.** A persistent per-user preference, "Continue with other workflows". When it is on, the client names the next workflow before the first edit in it. When it is off, the client shows the empty state with a one-click switch. |
| ASN-21 self-review fallback | **Keep, and show it.** The dataset-scoped final self-review exception is kept. The visit and the decision summary label it "Self-review exception". |
| ASN-20 Skip | **Keep.** One-click Skip with no reason: partial work is saved and released, and the item may return when nothing else is left. Terminal outcomes stay separately named actions that need a reason (area 08). |
| Feedback coupling | **Fix.** Feedback and profile enrichment load independently of the geometry the editor needs. "Feedback unavailable" is distinct from "No feedback". |
| ASN-33 offline bundle and sync | **Drop.** Delete the server routes, DTOs, `labello-domain/src/offline.rs`, `labello-storage/src/sync.rs` and their tests. A future offline design starts from the F8 projections and leases. Update `README.md#current-limitations`, `AGENTS.md`, `docs/api.md` and `docs/persistence.md`. |
| ASN-34 independent agreement | **Deferred (F1).** |
| ASN-05 score focus | **Keep.** It is an incentive only and has no effect on claim priority. |

### 04 Canvas and bounding-box annotation

The interaction contract in CNV-01 to CNV-27, CNV-29 to CNV-33 and CNV-36 is
kept exactly, pinned by shared golden vectors for geometry, gestures, hit
priority and clamping. The changes and drops are below.

| Capability | Decision |
|---|---|
| Rendering | **SVG overlay.** An HTML image or bitmap plus one SVG overlay under a single viewport transform. Handles and objects are DOM elements with focus and ARIA. Benchmark dense scenes early, measuring input-to-preview delay, dropped frames, hit latency and heap after repeated claim and release. Fall back to a Canvas2D layer for many objects only if the benchmark requires it. |
| Tool boundary | **Change, under F9.** A viewport owner provides screen-to-image transforms, hit tolerance in CSS pixels, pointer capture, navigation and cancellation. Each registered tool provides a geometry schema and version, a pure begin/update/commit/cancel reducer, hit and hover rules, accessibility descriptions, keyboard commands and a read-only renderer. The workflow owner decides between author, draft, confirm and reject. Geometry identity is in original-image pixels. |
| CNV-34 original detail | **Change.** An explicit, bounded "Load original detail" action (button and shortcut) swaps in the original pixels while preserving zoom and geometry. The Data Saver preview remains the default. |
| CNV-06/13/32 keyboard geometry | **Change.** Labeled x, y, width and height fields in original pixels in the inspector. On the canvas, arrow keys move the selected box and Shift or Alt with an arrow resizes it, in defined pixel steps. Edits are grouped for undo, and focus is visible. Close the WCAG gap. |
| CNV-29 empty Overview | **Change.** An explicit "Confirm no objects" action for eligible empty Overviews, with the same completion semantics as ordinary completion and visibly separate from Skip. |
| CNV-30 suppressed boxes | **Change.** A read-only "Show suppressed" toggle reveals hidden boxes and names the retained object that suppresses each one. Editing remains governed by assignment policy. |
| CNV-22/23 device gate | **Release gate: iPadOS Safari with Apple Pencil.** Cover pen edits, finger pinch while the pen is held, capture loss, mixed input and 200% zoom. Other pen platforms are best effort. Desktop mouse, trackpad and keyboard are always gated. |
| CNV-28 missing-location pins | **Drop.** Delete the scaffolding and the retired write route. CNV-27, the historical missing-object evidence, is kept as a read-only view. |
| CNV-35 agreement, per-box attributes, cross-workflow reclassification | **Deferred (F1).** |

### 05 Skeleton annotation and task types

All capabilities are kept for parity except the changes below.

| Capability | Decision |
|---|---|
| Task-type registry | **Change, under F9.** A build-time Rust registry keyed by a stable kind ID and payload revision. Each entry supplies config, draft and final schemas, validators, bounds and supported workflow variants. Import, export, inference, review and statistics adapters are registered per kind, and a missing adapter disables the operation with a reason. Event writing, leases, reasons, authorization and transactions stay in the shared core. The backend publishes a capability manifest, and the frontend bundles editors keyed by the same ID and revision. Unknown kinds are listable and read-only. Polyline and image classification are design probes and are not shipped. The touch-point map in report 05 §8 is the implementation checklist. |
| New persisted kinds | **Rule.** No new kind may write until reader compatibility is gated. The v2 and v3 decoding, digests and replay at every event boundary are preserved. |
| SKL-16/19, D10 landmark entry | **Change.** The inspector shows the named point list. Any eligible slot, including slot 0, can be placed, marked Occluded or marked Not present in any order. Sequential "Place next" remains the fast default. |
| SKL-06/35 template changes | **Change. High-risk persistence change.** Skeleton templates get immutable revisions, and assignments and annotations pin the revision they were made with. Display-only edits (labels, colors, description) are allowed freely. Changes to identity or order create a new revision with an explicit landmark mapping. This needs an event and config schema design, replay, import, export and migration coverage, and updates to `docs/event-history.md` and `docs/persistence.md`. |
| Landmark reordering | **Change.** Move up and down in the template editor. It is free while no annotation uses the template; otherwise it is part of a new revision. |
| D09 cross-worker resume | **Fix.** Server-side drafts store each slot as positioned, occluded, absent or unanswered. Deliberate absences and unanswered slots both survive Skip, reload and a change of device or worker. Zoom and selection stay personal. |
| Review auto-stage | **Fix.** "Complete" means that every slot is answered under policy, not that every slot has a position. |
| Overlapping landmarks | **Fix.** Hit testing picks the nearest eligible landmark within tolerance, not the first match. The named point list gives a non-pointer selection path. |
| Standalone poses | **Keep.** A pose needs no box. Imported, generated or migration links are shown explicitly. |
| SKL-36 distance agreement | **Deferred (F1).** |

### 07 Prelabels

All capabilities are kept for parity except the changes and drops below.

| Capability | Decision |
|---|---|
| PRE-11/12 batch generation | **Change, under U1.** One "Predictions" panel lists every workflow with a bound model, both box and pose. It shows live status per workflow: prepared, pending, failed with reason, or paused with scope. A single "Generate predictions" action starts the run. Preflight runs automatically as a dry run whenever the selection changes, and its blockers and reuse counts appear inline. The word "preflight" disappears. Progress arrives through SSE (F7). Pose batch generation is new backend scope. |
| PRE-14 pause scopes | **Fix.** The panel lists the current pause scopes with their run identity and last update. |
| Reset | **Change.** "Reset" on an edited, unconfirmed predicted object restores its original predicted geometry as an undoable edit. Evidence and identity are untouched. This is distinct from admin removal and pause. |
| Model failure | **Change.** Admins keep the scoped pause. Annotators see a specific reason, "Predictions unavailable: …", and can annotate untouched images manually. Decisions already displayed are preserved. |
| Display rule | **Keep, must preserve.** A prefetched hint can still be replaced until it is displayed. A displayed hint keeps its signed original through edits, resets and retries. The client treats evidence as opaque and never reconstructs it from canvas coordinates. Stable suggestion and annotation IDs are kept for retries. |
| PRE-24 browser inference scaffolding | **Drop, under C1.** Delete the model-delivery, local-inference and browser-result submission scaffolding and its DTOs. The PRE-23 historical trust fields stay readable. Fix the Prelabel evidence section of `docs/api.md` (D17). |
| Skeleton deletion text | **Fix.** Use per-geometry wording, such as "Skeleton deleted". |
| PRE-25 annotator model picker, bulk accept, prediction import | **Deferred (F1).** |

### 06 Review

All capabilities are kept for parity except the changes below. The transaction
rules must be preserved: an unchanged approval completes the item, and a
substantive correction starts a fresh round (additions go to Objects review,
edits to another Overview). Per-version receipts, cross-task reviewer
independence and the same-visit history exception also stay. The storage tests
remain the parity gates.

| Capability | Decision |
|---|---|
| Review projection | **Change, under F8.** A review workspace projection containing an opaque target token, task and variant, versioned original geometry, effective outcome, draft sequence, editable capabilities and operation-specific blocked reasons. Commands carry a stable command ID, the actor-bound lease, the expected target and sequence, and a typed intent. The server derives actor, timestamp and supersession, and returns a receipt with the required next pass and normalized conflicts. |
| REV-16 rejection | **Keep correction-only.** No "Return to author" action. |
| REV-23, D15 return reasons | **Change.** A recorded return reason is shown on the reopened item to the next reviewer, and in the original annotators' image feedback. It carries actor, time and originating action. There are no push notifications. |
| REV-11 comparison | **Change.** A keyboard-accessible toggle between original and proposed geometry, plus a change list of additions, edits, removals and disposition changes. The amber proposed overlay remains the default. Each task type registers its read-only original and proposed renderer and an accessible diff summary (F9). |
| REV-20/24 legacy review and revisions | **Resume only.** Outstanding legacy whole-image passes and reopened-review revisions are completed through the generic projection UI, and no new ones are created. Staged revision decisions recover after reload only after exact lease and fingerprint revalidation. The previous effective outcome stays in force until atomic submission. |
| Objects correction text | **Fix.** In Objects, "Submit correction" publishes immediately, so the copy must not say "until submitted from the overview". The disabled tooltip states the actual blocker. |
| REV-25 missing-object evidence | **Keep read-only** (see CNV-27/28). |
| REV-26 swipe, quorum, agreement | **Deferred (F1).** |

### 08 Box-to-skeleton migration

All capabilities are kept for parity except the changes below. The following
semantics must be preserved:
- exactly one skeleton or one audited exclusion per frozen guide
- reserved output identities
- digest-bound reconfirmation that produces a receipt only
- per-item contribution and review eligibility
- exact-version races
- guide invalidation
- atomic companion writes
- independent review of the companion box

| Capability | Decision |
|---|---|
| Migration projection | **Change, under F8.** A server work-item projection carrying item kind and ID, source geometry and revision, output or exclusion, displayable provenance, effective permissions, previous and forward availability, blocking reason, progress denominator and an opaque revision. It is returned on claim, on display and after each mutation. Canonical encoding and resolution between current and legacy modes are server-side. Selecting an item, loading historical geometry or replaying an acknowledged request never creates a mutation. |
| Conversion framework | **Change, under F9.** A registered conversion definition declares source task, destination task, immutable source selection, versioned conversion policy, cardinality, permitted dispositions, completion condition and companion policy. Box to skeleton is the first implementation. Geometry editing, focus and companion generation are per conversion; leases, history and review are shared. |
| MIG-01 in-place conversion | **Change. An exception to F1 parity, and a high-risk persistence change.** Data admins can start a conversion on an existing dataset's box task. Under U1 this is one "Convert task" panel: source task, target skeleton workflow (new or existing), live eligibility counts and conflicts, and a single "Start conversion" action. It needs a design for freezing the source selection (snapshot of guide versions), eligibility, event and provenance records, interaction with ongoing work on the source task, cancellation and recovery, and updates to `docs/migration.md`, `docs/import.md`, `docs/event-history.md` and `docs/persistence.md`. |
| MIG-13/18 actions | **Change.** Four named actions: "Save object" resolves one guide; "Skip for now" saves partial work and releases it; "Exclude object" is terminal and needs a category and a reason; "Submit image" is the full-image check. Skip never excludes on any path, including the legacy click-another-guide navigation. One-point rapid entry stays as a shortcut, with intent recoverable after a failure. |
| MIG-16 progress | **Change.** Show canonical resolved versus expected guides with an annotated and excluded breakdown, discoveries counted separately, and Overview confirmation as its own status. |
| MIG-25 resubmission | **Keep.** Reconfirmation produces a receipt only when the digest matches exactly; changes follow normal review invalidation. |
| Legacy passes | **Resume only** (consistent with area 06). Outstanding historical passes and direct revisits are completed; the normal picker creates only current item leases. Artifact-upgrade failures appear as operator recovery messages. |
| Editor attribution | Show the source guide and revision, disposition and saved reason, the author where already exposed, independent box review state, and whether reconciliation would overwrite a human change. Detailed import manifests stay in the administrative workflow. |
| Reverse companions | **A per-conversion policy.** The mandatory linked box and its independent review are kept for box to skeleton. |

### 12 Dataset inspector and browsing

All capabilities are kept for parity except the changes below. Reading Inspect
and toggling overlays append no events. Every read is authorized on the
server.

| Capability | Decision |
|---|---|
| D13 list loading | **Fix.** Compact tile DTOs and an opaque cursor keyed by the normalized sort tuple plus image ID, bound to dataset, filters and index generation. The client keeps a bounded window around the viewport. The server maintains a rebuildable ordered index with workflow and class summaries and explicit invalidation. Exact counts are computed once per generation and query. Benchmark first result, deep navigation, stale cursors, cold filtered reads and retained memory at 100,000 images. |
| D13 stale return | **Fix.** Refresh keeps the typed reason, fetches fresh state, shows the changed eligibility and requires reconfirmation with a new operation ID and sequence. Retry after an unknown outcome is distinct from a conflict after confirmed stale state. The client enforces the 100-workflow cap, and the server stays authoritative. |
| INS-20 admin catalog | **Merge into Inspect.** One browser with a grid and table view switch. Admins additionally see metadata columns (dimensions, bytes, paths, workflow status) and admin actions. The filters and cursor API are shared. |
| INS-23 URLs | **Change.** `/datasets/:id/inspect?image=…` plus the applied filters and sort in the URL. Back restores the list position. Return reasons never go in URLs. A linked image is shown even when it falls outside the current results, with an explicit indication. Absent, forbidden and filtered-out selections each have defined behavior. |
| INS-22 history | **Change. An exception to F1 parity.** A paged, authorized event-summary timeline per image (sequence, actor, workflow, decision, reason), visible to members. Replaying and comparing historical geometry is deferred. |
| Discovery additions | **Change. An exception to F1 parity.** Class matching scoped to the selected workflow (the old image-wide semantics are dropped from the new UI). Filters by event actor and action, and by UTC event-time range, labeled as such. Search by image ID, BLAKE3 hash and known duplicate paths, with all known paths disclosed on demand. A user-selectable sort by path, last change or status. All of this is server-side. |
| INS-13/14 overlays | **Change, under F9.** Per-kind overlay renderer, legend and accessible description. Unknown kinds are marked "unsupported" and stay browsable. |
| INS-24 original detail | **Change.** The same explicit "Load original detail" action as CNV-34. |
| INS-18 bulk return | **Keep per image.** Return stays atomic per image; no cross-image bulk action. |

### 11 Statistics, leaderboard and scoring

All metric definitions in STA-02 to STA-22 are kept exactly. These are:
- the eligibility denominator, exact hundredths, and reward and deduction dates
- deduplication keys, author attribution, UTC boundaries
- "unavailable" being distinct from zero
- the score formula and its square-root display

The changes are below.

| Capability | Decision |
|---|---|
| Aggregation location | **Change.** A versioned Rust read model computes everything. The reads are split by purpose: the workspace header (area 01), the dataset summary, the authorized aggregate across datasets, paginated ranked rows (exact rank, numerator, denominator) and range-bounded chart series (with the cumulative opening balance before the range). Each carries server day, sample time, policy version and unit. The browser never ports scoring or aggregation. SSE invalidates the reads (F7). Authorization across datasets is verified at query time. Peer histories are never stored in shared browser caches. |
| Unit labels | **Change.** Distinct labels for "confirmed items", "credited objects" and "final workflow submissions". Throughput is labeled "active human-revision annotations and recorded reviews". UTC and denominators are shown next to the values. |
| Peer visibility | **Keep the dataset-role boundary.** Members of a dataset see that dataset's leaderboard and peer histories, and nothing beyond. |
| STA-03/24 progress | **Change. An exception to F1 parity.** A percent-complete figure: completed eligible image/workflow pairs divided by all eligible pairs, per dataset and per workflow, with an empty state when nothing is eligible. Image-level and class-level completion are deferred. |
| STA-20 podium | **Change.** Three slots plus "and N tied", with exact points on demand. Ranks follow exact points consistently across pages. |
| STA-17 streak across all datasets | **Keep the sum, and label it** "across accessible datasets". The header streak stays per workspace dataset. |
| Accessibility | **Change.** Every value shown on hover has a focusable or touch equivalent. The heatmap has a keyboard-accessible daily table. The table and list are sortable and semantic. Focus is returned, drafts are preserved, and reduced motion is honored. |
| New task types | **Rule (F9).** Each kind declares its completion unit, review target, score eligibility and weight, and historical behavior before it may appear in rankings. |

### 09 Dataset import

The behavior of the four profiles, both source transports and all server
mechanics (IMP-01 to IMP-36) is kept. These are sealing, plan hash, replay
verification, atomic publication with no replace, startup recovery, limits and
owner authorization. Import still creates a new dataset from ground truth
only. The presentation changes completely under U1.

| Capability | Decision |
|---|---|
| IMP-29 wizard | **Replace with a single "Import dataset" panel.** (1) Source: a browser folder or a permitted server folder. Hashing and upload start in the background as soon as a folder is chosen, with progress shown inline. (2) Detected automatically and editable: the format profile from the descriptors found, the descriptor files and splits, and the dataset name and ID suggested from the folder name. (3) An inline mapping table for classes, keypoints and target workflows, with instant local validation of simple fields. (4) A live summary from a debounced server dry run after each edit: images, objects, tasks to be created, clipped and skipped counts, and warnings and blockers attached to the row they concern. (5) One "Import dataset" button. Progress arrives through SSE, and the panel ends as a link to the new dataset. The words preflight, plan, plan hash, seal and publication never appear. |
| Plan contract | **Change, under F3.** A versioned editable plan schema with allowed transformations, typed parameters, defaults, field errors and stable diagnostic IDs. The server returns a draft revision and an accepted plan hash, and the commit requires the exact accepted revision. The client never re-implements semantic readiness. |
| IMP-25/26 compatibility options | **Change.** Strict defaults. An option appears inline only when the dry run finds affected data, stated with its concrete consequence, for example "312 images have no label file: block, mark incomplete or treat as background". |
| IMP-24 authority | **Change.** One dataset-level choice, "Imported labels are final ground truth" or "Imported labels need review", with the exhaustive-labels attestation inline. Per-class overrides are in the mapping table. |
| IMP-32 recovery | **Change.** An "Imports" list of the user's own jobs with durable job URLs (`/imports/:jobId`). Each job shows the last confirmed progress, the next recoverable action and whether the folder must be reselected. No entry by job ID. |
| D03 resume near the cap | **Fix.** Reconcile already-registered files before the aggregate admission checks, and retain fresh digest verification. |
| D04 no-progress chunk | **Fix.** The client requires positive progress on nonempty chunks and fails visibly otherwise. |
| IMP-07 hashing and registration | **Change.** Incremental hashing in a Web Worker. Registration in bounded batches. An explicit resume and status operation keyed by stable file identity. |
| IMP-31 cancel | **Change.** Shown as pending until acknowledged. Disabled during the protected commit, with an explanation. The durable outcome is reported. |
| Scope | **Deferred (F1):** merge, predictions, masks, archive and remote sources. Acceptance is tested against the configured production limits; COCO at official scale is not a launch criterion. |

### 10 Export and snapshots

Server export semantics (EXP-01 to EXP-21) are kept. These are completeness,
review, coverage, migration and prelabel rules, geometry encoding, original-byte
validation, manifest and checksums, immutable ZIP, quotas, expiry, recovery,
round-trip guarantees and browser-managed streamed download. The presentation
changes under U1.

| Capability | Decision |
|---|---|
| EXP-10/16 export flow | **Replace with a single "Export" panel.** (1) Format: YOLO detection or YOLO pose. (2) Workflows and classes with an automatically filled class-index mapping that can be reordered, and inline pose keypoint validation. (3) Splits: existing membership by default, a fallback for unassigned images, and genuine conflicts resolved inline per image. (4) A live summary from a debounced server dry run: images and objects to be exported, and what is omitted and why, with blockers placed at their cause and a link to where they can be fixed. (5) One "Export" button. Progress arrives through SSE. Finished ZIPs appear in an **Exports** list with creator, expiry and Download. The words capture, preflight and Start never appear. Acknowledging the summary is not persisted. |
| D01 split override | **Fix.** The server accepts an override only for an image with genuinely conflicting memberships. |
| EXP-16/17 shared jobs | **Dataset-wide and attributed.** All dataset admins see all exports with their creator, and cancel names the specific job. |
| Delivery | **Fix.** One checksum verification per download instead of separate HEAD and GET passes. Phase progress counts and paged diagnostics, without growing each update. "Download requested" stays distinct from "file saved". |
| Formats | **Keep YOLO detection and pose (F1).** New formats come later through a server exporter registry, each with an explicit loss, coverage, geometry and reader contract and round-trip fixtures. |
| D02 snapshot consistency | **Fix.** The raw log and the replayed state come from the same per-image locked event cut. Timing across images is documented. |
| EXP-22 to EXP-25 snapshots | **Change.** Labeled "Annotation and audit copy", with included and omitted assets summarized before creation. A streamed download of the whole snapshot that preserves directories, the manifest exposed, and per-file download kept. The catalog shows summary rows with details on demand. Creation takes an idempotency key. Snapshots stay download-only with no restore (F1). |

### Cross-area: New dataset

| Capability | Decision |
|---|---|
| AUTH-13, ADM-04/05, IMP | **One "New dataset" panel** at `/datasets/new` under U1. The source choice is: Empty, "Copy schema from…" (pinned to the previewed revision) or "Import from folder" (the area 09 panel). Fields adapt to the source, and a single "Create dataset" button finishes. The bootstrap-administrator gating is unchanged. |

### 13 Client state and persistence

| Capability | Decision |
|---|---|
| State architecture | **Change.** Server state lives in a query cache (TanStack Query for Svelte or equivalent) that SSE invalidates. Local UI state is separate. Durable drafts are in a new IndexedDB schema (F5). A single command coordinator owns everything that changes a lease (claim, display, leave, submit, release) with explicit dependency and shutdown rules. Components never claim or release on mount or unmount. Obsolete reads are ignored, and obsolete claims are still released. |
| CST-03/07 draft validity | **Keep.** A draft is restored only after the server confirms the editable work for the exact account, assignment, lease and event sequence. A late server acknowledgement never overwrites newer local edits. |
| CST-07/09 restore UX | **Change.** A valid draft for the exact live work item is restored automatically, with an undoable notice "Restored unsaved changes · Discard". Stale or conflicting drafts get an explicit choice. Admin configuration drafts require explicit acceptance (ADM-36). |
| CST-10/20 save status | **Change.** Two explicit states: "Saved on this device", shown only after the IndexedDB commit, and "Saved to server". The `beforeunload` warning applies only to input not yet saved on the device. The managed build reload keeps its save barrier. |
| D11 cross-tab garbage collection | **Fix, under F6.** Deletes are conditioned on the record revision inside one write transaction. Undecodable records are swept too. |
| D12 failed draft read | **Fix.** Draft protection is never silently disabled. The user chooses between "Retry" and "Continue without local protection", and "Cannot protect this draft" is distinct from a server save failure. |
| Demo and presets | **Drop at cutover (C1, T1).** Named MSW scenarios and component stories in a development-only scenario gallery. There is no production demo entry point. |
| New task types | **Rule.** Each kind declares its recoverable fields, revalidation against fresh state, discard path, pending-input navigation policy and behavior during a deployment update. |

### 14 API contract

| Capability | Decision |
|---|---|
| Resource model | **Change, under C1.** A consistent resource model: dataset-scoped paths such as `/api/datasets/{id}/work-items/…`, `/api/jobs/{id}` and `/api/events` for SSE. camelCase JSON. One error envelope with a stable code, safe message, field errors and `requestId`. Old paths are deleted at cutover. Extractor and fallback rejections are normalized into the same envelope. |
| Jobs | **Change.** One uniform job resource for import, export, ingest, prelabel runs, snapshot creation and in-place conversion. A common envelope (id, kind, dataset, creator, phase, progress, cancelable, outcome, diagnostics link) with per-kind payloads. Progress arrives through SSE. Visibility per kind: import jobs are scoped to their creator, the others dataset-wide. One Activity UI lists them. |
| Typing | **Change, under F3.** Rust wire DTOs separate from domain types. Discriminated unions instead of nullable or overloaded responses. JavaScript-safe integer encoding. Capped arrays and strings. Revision tokens and stable item identifiers in commands. Binary, redirect and header behavior represented in the generated schema. CI diffs the OpenAPI document and runs Rust serialization fixtures and browser consumer tests. |
| Removed at cutover | Routes used only by egui or by retired features: missing-object rejection write, unassigned helper variants, dataset keybinding aliases, offline bundle and sync, browser inference and model delivery, legacy queue-size handling. The OAuth callback is modeled as navigation. `GET /imports` gains a client. |
| Build identity | **Change.** It tolerates unknown fields, so that additive changes stay compatible within the managed reload. |

### 15 UX system

| Capability | Decision |
|---|---|
| Routes | **Adopt.** `/login`, `/about`, `/datasets`, `/datasets/new`, `/imports/:jobId`, `/datasets/:id/annotate`, `/datasets/:id/review`, `/datasets/:id/inspect?image=…`, and `/datasets/:id/admin/{overview,people,schema,automation,images,snapshots,exports}`. Statistics (with its own dataset scope) and Settings are overlays held in query state on the current route. Back closes them and returns focus without remounting the workspace. Work URLs resolve the visitor's own current assignment and never claim on preview. Route change, Back, dataset switch and sign-out share one draft and lease decision path. Caddy falls back to the HTML entry for client routes. |
| Components | **shadcn-svelte with Tailwind.** Copied-in components built on Bits UI primitives, styled with Tailwind and design tokens in CSS custom properties. Annotation overlay colors come from a shared renderer palette. Native HTML controls, semantic landmarks, tables, fieldsets and live regions. One accessible dialog and menu implementation, tested for nested overlays, focus restoration and mobile scrolling. |
| Viewports | **Desktop, tablet and phone**, matching the current responsive matrix. Phones get the compact drawer layout. Primary decisions, item phase, side toggles and fit and refocus remain reachable at every width. Secondary commands move into More. |
| Activity | **Change.** A header "Activity" indicator lists the user's relevant running and finished jobs (the uniform job model from area 14) and links to each job's panel. The per-feature Exports and Imports lists remain. |
| Action catalog | **Keep.** One action catalog drives labels, command search, shortcuts and overflow placement. |
| Accessibility | **WCAG 2.2 AA plus the stricter product contracts** in `docs/ui-design-guidelines.md`. Before claiming support: keyboard-only end-to-end runs in real browsers, automated role, name and state assertions, and one named screen-reader and browser pairing. An accessible object list stays synchronized with canvas selection. |
| Theme and locale | **Dark only, English only (F1).** Semantic tokens and externalized strings are in place from the start. |

### Amendment A1: completion-oriented scheduling and dataset completeness

Adopted from [completion-balancing.md](completion-balancing.md). This
supersedes ADM-23 (task balance as the scheduling goal), the deferral of
image-level progress in STA-03/24, and ASN-05 keeping score focus independent
of the completion goal. Pair progress and independent scoring are retained as
secondary measures.

| Topic | Decision |
|---|---|
| Completeness headline | "N of M images fully labeled", where every enabled workflow has verified terminal evidence. It reuses the export completion predicate (`domain state/export.rs`). The image histogram by remaining workflows, "Last workflow on N images" per workflow (split into needs labeling and needs review), the "Outside full coverage" bucket for excluded pairs, and the unknown or repair counts sum to the dataset size. Export readiness is shown separately, in the Export panel. An incremental server read model is invalidated through SSE. |
| Claim ordering | **Adopt as the default for all datasets at cutover, both new and existing.** Within the selected queue, the order is fewest remaining workflows, then a ready terminal Overview, then less remaining work in the task, then image ID. Images outside full coverage go last. A displayed item is never revoked. |
| Hard veto | **Never in completion mode.** Ordering and suggestions only. The legacy `imbalance` window stays readable for rollback and is not enforced. |
| Switch suggestions | A server-computed yield over the next 8 distinct claimable images per workflow, using weight 1/4^(d−1), halved when downstream approval is still needed, and divided by the estimated remaining items. Live leases are subtracted. After a dwell of 8 confirmed items, the server suggests a switch only when the alternative's yield exceeds 1.5 times the current one, at item boundaries only. Example copy: "Switch to Pose review? On 12 available images, this is the last workflow." with "Switch to Pose review" and "Stay here". Manual switching is always possible. Dwell is session state, not persisted. The only admin control is "Items before suggesting a switch" (default 8, range 1–32). Exhaustion follows ASN-04. |
| Roles | Annotation and review have separate role queues and rankings. Annotators see "Needs review next" for downstream demand. |
| Score focus boost | **Versioned at launch.** Future intervals select the workflow by the same marginal yield rule at the interval boundary. The selection rule is versioned prospectively and actual winners are persisted. Historical awards are never recomputed. |
| Persistence | No new persisted workflow events for ranking, dwell or suggestions. A configuration-version decision follows the compatibility analysis in the design document. |
| Evidence | Keep the simulator with the experiment evidence. Before tuning defaults, validate with continuous arrivals, dense objects, slow review and opt-out rates. |

### Amendment A2: backend architecture

Adopted from [backend-architecture.md](backend-architecture.md).

| Topic | Decision |
|---|---|
| Crates | Delete `labello-client` at cutover. A new `labello-contract` crate holds the wire DTOs and has no dependency on the domain. The API owns route documentation through **aide**, generating a checked-in OpenAPI document, then the TypeScript client. Projections and revision checks live in storage transactions. |
| v4 timing | **Same maintenance window as the frontend cutover.** Take a verified full-root backup, run the resumable v3 to v4 upgrade (template revisions, four-state pose drafts, conversion provenance), then switch the frontend. Rollback means restoring the backup. The upgrade and replay must be rehearsed on a copy of production data before the window. |
| Ambiguous historical pose mappings | Display read-only and require an explicit mapping for future work. Never bulk-relabel by slot position. *(The recommended default was adopted.)* |
| Source annotation during in-place conversion | Allowed, with frozen guide versions, explicit conflicts for changed guides and independent reconciliation. Cancellation preserves committed work and its provenance. *(The recommended default was adopted.)* |
| Retention | Submission receipts are kept with history. Private retry controls are kept at least through the supported reconnect interval. Artifacts follow the existing per-kind quotas and expiry. *(The recommended default was adopted.)* |
| 100,000-image performance budget | Measure cold and warm latency, deep-page p95 and peak RSS on the deployment hardware under concurrent claims, and agree thresholds from that baseline. *(The recommended default was adopted.)* |
| Workstreams | (1) Contract slice. Then in parallel: (2a) commands and leases, (2b) jobs and stream, (2c) ordered reads, statistics and completeness, (2d) registry and v4, (2e) admin and session. Then (3) integration and (4) cutover. |

### Amendment A3: visual direction

| Topic | Decision |
|---|---|
| Direction | **A "Touchline"** from [design/directions.md](design/directions.md): plum-graphite chrome with no green, so the camera frame is the only green on screen; Atkinson Hyperlegible; a 4 px completeness rail on every work screen. Borrowed from B: class shape glyphs and a live pixel size on the active object. Borrowed from C: a per-image completion grid on the progress page, which also serves as an entry into Inspect. C's dimming of non-active objects is not adopted. |
| Shared rules | No grass-green class hues. A halo is required on every class color. State colors stay off the image: states appear in bars and lists with an icon and a word, and only the stroke style changes on the image. |
| Class colors | **Auto-migrate.** A validator in the schema editor enforces the compliance rule. At cutover, existing dataset class colors that violate it are replaced with the nearest compliant color. This is a recorded configuration change, a backend package owned by Astra. The rule and mapping algorithm are specified in `design/design-system.md`. |
| Real-frame validation | Pending. `~/datasets/hslvision/` was named, but the directory doesn't exist on this machine (`~/datasets` is empty). Re-validate the palette on real HULKs frames once they are available. |

### Amendment A4: qualification and cutover

| Topic | Decision |
|---|---|
| Screen reader | **NVDA with Firefox** is the named desktop pairing for the accessibility gate (package 43), alongside iPadOS Safari with Apple Pencil for input. |
| Downtime | **Very flexible.** Labello currently has essentially no users. The window can be at any time and may last longer than a day. Rehearse anyway, but the window needs no engineering to fit a time limit. |
| Kickoff | P0 starts now: package 01 (parity ledger and fixtures), then 02 (defect witnesses). Astra subagents each work in an isolated worktree with one draft PR, based on `refactor/modernize-frontend`. |

### Amendment A5: design phase 2 and defect witnesses

| Topic | Decision |
|---|---|
| Design system | Adopt [design/design-system.md](design/design-system.md) and the nine prototypes in `design/screens/` as the reference for package 27 and all frontend packages. |
| REV-11 proposed geometry (amends area 06) | **No amber overlay and no violet for prelabels.** Proposed and predicted geometry is drawn in the class color, dashed for predictions, with the original as a dotted outline behind it. A Proposed/Original toggle (key O) and the change list remain. State is carried by stroke style, not color (A3). |
| Class-color rule | As specified in `design/design-system.md`. The constraints are: luminance Y ≥ 0.30 (7:1 against an always-black halo); OKLCH chroma ≥ 0.10 and lightness ≤ 0.95; hue outside 115°–175°; pairwise OKLab distance ≥ 0.080 (enforced only for the class being edited). The reference implementation and test vectors are in `design/class-colors/class_colors.py`. Migration is deterministic and idempotent and keeps colors that already comply. |
| Import and quick-create colors | **Use the shared compliant default palette in class order.** Hash-based colors are dropped, since about 86% of them fail the rule. Package 47 owns this. |
| D17 `allowReviewerCorrections` (amends area 02) | Witness PR #242 showed the flag changes whether historically corrected work is exportable. **Keep its persisted meaning for export and replay compatibility.** Remove it only from the editable admin UI and new writes, never from readers. Export eligibility for history recorded under the flag must not change. |
| Flaky test | An existing concurrent-approval test failed once during WP02 and passed on rerun. Track it in package 41 as a determinism item; do not paper over it. |

### Amendment A6: backwards compatibility

| Topic | Decision |
|---|---|
| Scope | **Feature backwards compatibility is not required.** This covers API and client compatibility: no shims for egui or legacy routes, and legacy endpoints and DTOs may be deleted freely before cutover. It also covers legacy workflow kinds: there is no UI or resume support for legacy whole-image review passes, legacy migration navigation, retired missing-object evidence, historical browser-prelabel trust fields, or the `allowReviewerCorrections` semantics. |
| Data retention (unchanged and mandatory) | **Production datasets must stay loadable and must be migrated without losing any labeling progress.** That means every annotation, review outcome, exclusion, provenance record, score and export eligibility. The persisted readers, including the v2 reader and the v2 to v3 upgrade, stay until a one-way cutover migration has converted every production dataset and verified it by replay. |
| Legacy kinds at cutover | Instead of resuming legacy passes in the new UI, the cutover migration converts outstanding legacy passes and revisions into current work items. It folds legacy semantics into the migrated records so that effective outcomes and export eligibility are identical before and after. One example is the historical `allowReviewerCorrections` effect on export eligibility (D17). After the migration, code for those legacy kinds and flags can be deleted. This supersedes the resume-only rows in area 06 (REV-20/24) and area 08 ("Legacy passes"), and the A5 D17 row, all of which become migrate-then-delete. |
| Review threshold | Defect witnesses and tests that exist only to pin egui or legacy-client behavior that cutover deletes are bounded. One targeted fix round, then any remaining weaknesses become non-blocking notes. Under this rule, PR #242's D14 witness was accepted after six rounds. |

### Amendment A7: final merge to main

| Topic | Decision |
|---|---|
| Merge methods | **Squash-merge every normal PR**, including package PRs into the integration branch. **Rebase-merge only a branch that itself consists of squashed PRs**, such as the final `refactor/modernize-frontend` into `main`. |
| Final merge method | **Rebase merge.** The final PR from `refactor/modernize-frontend` into `main` is rebase-merged, so each package PR's squash commit (with its `(#NNN)` reference) lands on `main` as its own commit, preserving the PR history. |
| Integration-branch hygiene | `refactor/modernize-frontend` stays strictly linear: package PRs are squash-merged into it, with no merge commits. Orchestration documentation commits are allowed. Before the final PR, check that every commit builds and its message is meaningful; fold fixups if needed. Keep the branch rebased on `main` if `main` moves. |
| Repository setting | Rebase merging is currently disabled on `HULKs/labello` (`allow_rebase_merge: false`; only squash is allowed). A repository admin must enable it before the final merge. |

### Work routing

Frontend design and Svelte UI work is done by Opus 5.5 at high effort using
`/frontend-design`. All other changes (backend, docs, plans, reviews) are made by
GPT-6.2 Astra subagents at high effort. The main thread orchestrates.

## Summary

### Additions beyond parity

These are deliberate exceptions to F1.

1. Tutorial example images are rendered (ADM-18).
2. In-place box-to-skeleton conversion of an existing dataset's task (MIG-01). **High risk.**
3. Immutable skeleton template revisions with explicit mapping (SKL-06/35). **High risk.**
4. Landmark reordering, entry of any slot in any order, per-slot resume state (SKL).
5. Pose batch generation in the Predictions panel (PRE-11).
6. Load original detail, keyboard geometry entry, "Confirm no objects", "Show suppressed" (CNV).
7. Review comparison toggle and change list; return reasons shown to the next reviewer and the original annotators (REV).
8. Merged image browser with URLs, a history timeline, actor and date filters, ID, hash and alias search, and a sort choice (INS).
9. Percent complete and a tie-aware podium (STA).
10. Single panels for New dataset, Import, Export and Predictions (U1); the Activity menu; dataset-scoped presence; sibling-tab session sync; enrollment setting.

### Backend changes required

- **Contract (F3, area 14):** Rust wire DTOs, generated OpenAPI and TypeScript bindings, a redesigned resource model, an error envelope, a uniform job resource and an SSE event stream (F7).
- **Projections (F8):** work-item projections for the queue, review, migration and inspection.
- **Leases (F6):** leases scoped to tab tokens and targeted leave.
- **Admin writes:** an atomic, revision-checked admin save and a pinned schema copy.
- **Registries (F9):** the task-type registry and the conversion registry.
- **Reads:** server statistics read models, a streak endpoint and cursor-paginated inspection backed by an ordered index.
- **Dry runs:** debounced dry runs for import, export and prediction generation.
- **Deletions:** offline bundle and sync, browser inference scaffolding, legacy keybinding routes, the retired missing-object write, the `allowReviewerCorrections` wire field, and all egui crates and tooling at cutover.
- **Defect fixes:** D01 to D19 as recorded per area. Each needs a reproducing test first.

### Documentation to update with the implementation

- `README.md#current-limitations`, `AGENTS.md` (repository map and guardrails)
- `docs/api.md`, `docs/persistence.md`, `docs/event-history.md`
- `docs/configuration.md`, `docs/import.md`, `docs/export.md`, `docs/migration.md`, `docs/prelabels.md`
- `docs/architecture.md`, `docs/ui-ownership.md`, `docs/ui-design-guidelines.md`, `docs/verification.md`, `docs/deployment.md`
