## 1. Summary

Labello converts four versioned ground-truth profiles into new native datasets. A bootstrap administrator chooses the source and owns the job. [Access and profiles](../../../../import.md)

Both transports converge on a private sealed source. A browser uploads registered files by offset. A server-directory job copies a permitted directory. [Storage source service](../../../../../crates/labello-storage/src/import/source_service.rs)

The browser reads bytes for hashing. The server inspects YAML, parses labels, decodes images, calculates coverage and builds the plan. [Browser hashing](https://github.com/HULKs/labello/blob/5f5521ae4e2483070e1c1bacbce320d6084ce34e/crates/labello-ui/src/import_flow/browser_upload.rs), [format pipeline](../../../../../crates/labello-storage/src/import/formats/pipeline.rs)

The substantial frontend port is the editable mapping contract, including transformations, task definitions, warnings, acknowledgement and tracking which edits the server accepted. [Request mapping](https://github.com/HULKs/labello/blob/5f5521ae4e2483070e1c1bacbce320d6084ce34e/crates/labello-ui/src/import_flow/request_mapping.rs)

Publication depends on event replay, a matching plan hash and an atomic no-replace rename. The user can recover work by import ID. [Publication](../../../../../crates/labello-storage/src/import/publication.rs), [wizard shell](https://github.com/HULKs/labello/blob/5f5521ae4e2483070e1c1bacbce320d6084ce34e/crates/labello-ui/src/import_flow/views/shell.rs)

This inventory traces production code and existing assertions. No build, test or browser session was run.

## 2. Feature inventory

Evidence paths are repository-relative with these directory prefixes. U = `crates/labello-ui/src/import_flow/`, S = `crates/labello-storage/src/import/`, A = `crates/labello-api/src/handlers/imports/`, C = `crates/labello-client/src/`, W = `apps/labello-wasm/src/`. Admin means a bootstrap administrator. Owner means the creating administrator with current authorization. Service means the server performs the action for that job.

| ID | Capability and behavior | Role | Status | Code evidence (path:line) |
|---|---|---|---|---|
| IMP-01 | Discover availability, unavailable reason, enabled profiles/transports, permitted roots, versions, limits and manual-migration support. Normalize selection on load. | Admin | working | C/import.rs:34, U/state.rs:412, U/views/shell.rs:19, A/routes.rs:41 |
| IMP-02 | Source step validates safe destination ID, name, ground-truth attestation, provenance and server-folder selection. Collects exhaustive flag and comma-separated coverage scope. | Admin | working | U/views/source.rs:2, U/request_mapping.rs:2 |
| IMP-03 | Create durable owned job, reserve unique destination, restrict concurrent reservations and undo reservation on failed create. | Admin | working | A/routes.rs:118, S/jobs.rs:4, S/tests.rs:894 |
| IMP-04 | Server root picker browses paged directories under an authorized opaque root. Staged source picker selects descriptors or image-root representatives. | Admin/owner | working | U/orchestration.rs:211, U/orchestration.rs:306, A/routes.rs:50, A/routes.rs:422 |
| IMP-05 | Copy server directory under pinned root into staging. Reject links, unsafe paths/types and changed inputs. | Service | working | S/source/server.rs:1, S/source/validation.rs:1, S/tests.rs:3065, S/tests.rs:3320 |
| IMP-06 | Browser directory input handles selection and dismissal, reads relative names, rejects empty/unreadable or oversized selection before hashing. | Owner | working | U/browser_upload.rs:14, U/browser_upload.rs:80, U/tests.rs:476 |
| IMP-07 | Hash each file in 8 MiB slices. Register client ID, relative path, size and full digest. Reconcile opaque server IDs before descriptor inspection. | Owner | working | U/browser_upload.rs:119, U/orchestration.rs:729, A/routes.rs:235, crates/labello-ui/src/live/reduce_import.rs:74 |
| IMP-08 | Sequential binary chunks, digest and offset validation, accepted-byte/file progress, idempotent replay, recovery of excess unjournaled bytes and bad final digest. | Owner/service | working | U/orchestration.rs:794, W/raw_import.rs:4, S/source/browser.rs:72, S/tests.rs:383 |
| IMP-09 | Resume after reselection by reconciling path, size and digest and starting at accepted offset. Large matching registrations can hit the count cap first (section 7). | Owner | partial | A/control.rs:55, A/routes.rs:267, S/source/browser.rs:13 |
| IMP-10 | YOLO detect profile selects one dataset YAML and consumes five-column labels for direct boxes. | Owner | working | C/import.rs:13, S/formats/yolo.rs:1, S/tests.rs:145 |
| IMP-11 | YOLO pose profile reads shape, keypoint names and visibility, retains source boxes and plans skeletons independently. | Owner | working | S/formats/yolo.rs:588, S/formats/yolo.rs:785, U/tests.rs:850 |
| IMP-12 | Inspect YOLO splits server-side, refresh/retry, auto-check usable splits, invalidate old inspection after descriptor change. Block absent/wrong/unregistered YAML, invalid namespace/release, pending/failed/stale inspection or no usable selection. | Owner | working | U/views/source.rs:302, U/validation.rs:7, U/state.rs:611, S/formats/yolo.rs:478 |
| IMP-13 | COCO instances profile selects GT JSON and an image directly inside its exact local image root. Extract boxes, validate source structure and segmentation data where present. | Owner | working | U/views/source.rs:206, S/formats/coco.rs:1, S/formats/coco.rs:642 |
| IMP-14 | COCO keypoints profile imports source schema/poses and boxes. Add/remove instances or keypoints descriptors. Pair by explicit release, split and group, check common fields before joining annotation IDs. | Owner | working | U/views/source.rs:206, S/formats/coco.rs:478, S/formats/coco.rs:791, S/tests.rs:1651 |
| IMP-15 | Validate COCO descriptor kind, unique references and kind/release/split/group identities, portable identity tokens, registered JSON and image-root references. | Owner | working | U/validation.rs:63, S/formats/coco.rs:820 |
| IMP-16 | Seal registered/copied bytes, check completeness, digests and source fingerprint. Recheck before preflight, reseal verified legacy parser sources. | Service | working | S/source/sealing.rs:1, S/planning.rs:4, S/tests.rs:2562 |
| IMP-17 | Preflight parses selected descriptors, validates images, normalizes source facts, estimates exact native outputs. Present source images/objects, direct/clipped/skipped geometry, output annotations and coverage totals. | Owner/service | working | S/formats/pipeline.rs:1, S/image_validation.rs:1, U/views/plan.rs:2 |
| IMP-18 | Diagnostics summary, blocking severity even when collapsed, per-code impact/acknowledgement and bounded, paged examples. Reload diagnostics after plan changes. | Owner | working | U/views/plan.rs:128, U/orchestration.rs:622, A/routes.rs:628, U/tests.rs:43 |
| IMP-19 | Include/exclude categories, warn about dropped annotations. Check discovery count, missing or repeated source keys/IDs as applicable, selection and output presence. | Owner | working | U/validation.rs:90, U/validation.rs:153, U/validation.rs:507 |
| IMP-20 | Edit class ID/name/color and independent box/skeleton workflow IDs/names. Validate safe nonempty IDs, names, hex color, collisions across included classes and all generated tasks, task count. | Owner | working | U/views/plan.rs:216, U/validation.rs:176, U/validation.rs:380, U/validation.rs:517 |
| IMP-21 | For each target choose direct, omit, derived envelope, box-relative template or manual box guide as supported. Validate available source geometry, unique target and allowed transformation. Omitted outputs generate no task. | Owner | working | U/validation_support.rs:55, U/validation.rs:226, U/tests.rs:829 |
| IMP-22 | Envelope editor validates finite bounded padding, integral minimum pixels and inclusion of hidden points. Template editor validates ordered named points, normalized coordinates, allowed visibility/absence, at least one present point. Reject extraneous parameters. | Owner | working | U/validation_support.rs:101, U/validation_support.rs:338, S/tests.rs:1247 |
| IMP-23 | Use source skeleton or edit target keypoint names. Require nonempty unique names within advertised limit. Gate manual migration on capability, exhaustive labels, absence of direct skeleton and a direct box guide. | Owner | working | U/validation.rs:282, U/validation.rs:322, U/validation.rs:432, S/tests.rs:914 |
| IMP-24 | Select authoritative ground truth, require approval or seed future annotation per category. Warn about pending/approval outcomes, require exhaustive attestation for authority and scoped confirmation for seeds. | Owner | working | U/validation.rs:476, U/validation.rs:553, U/state.rs:640, U/tests.rs:771 |
| IMP-25 | YOLO compatibility options govern missing labels (block/incomplete/background), exact duplicate rows (block/deduplicate), missing pose names (block/generate indexed), all-zero poses (incomplete/preserve absent). Warn and acknowledge applicable consequences. | Owner | working | C/import.rs:889, U/validation.rs:575, S/tests.rs:2299 |
| IMP-26 | COCO crowd options block, leave incomplete or exclude image-task. Strict structure or bbox compatibility. Both formats can block/clip bounds or block/merge cross-split duplicates. Clipping/derived output stays pending. | Owner | working | C/import.rs:906, U/validation.rs:642, S/tests.rs:984 |
| IMP-27 | Save mappings and re-run preflight. Mark previous report stale, clear diagnostics, bind exact submitted request to accepted response. Ready requires matching plan, sufficient category/task totals, valid draft and server readiness. | Owner | working | U/views/plan.rs:2, U/views/shell.rs:43, U/orchestration.rs:518 |
| IMP-28 | Commit by plan hash. Build config, image index, images, provenance and workflow events in staging, verify exact replay and publish atomically. Initialize dataset access and return success. | Owner/service | working | A/routes.rs:709, S/publication.rs:4, S/builder/verification.rs:1, crates/labello-api/src/tests/imports.rs:2 |
| IMP-29 | Render five progress stages and seven screens. Activity, files/bytes, images/objects and durable phases reported separately. Poll long operations without foreground spinner for every refresh. | Owner | working | U/state.rs:128, U/views/shell.rs:131, U/views/terminal.rs:2, U/tests.rs:7 |
| IMP-30 | Failure screen shows safe failure code, summary, retry eligibility. Retry commit for eligible build/verify/commit failures with plan, otherwise restart preflight. Start another import. | Owner | working | U/views/terminal.rs:31, U/orchestration.rs:665 |
| IMP-31 | Cancel before protected commit. Mark cancelled, remove source/spool/diagnostics/output and release reservation. Busy-state UI limits access during work. | Owner | partial | U/views/source.rs:395, U/views/terminal.rs:21, S/recovery.rs:4 |
| IMP-32 | Recover by ID and restore owned contract. Missing recovery information blocks unsafe continuation and offers restart. API can list owned jobs. | Owner | working | U/views/shell.rs:77, U/orchestration.rs:654, U/state.rs:449, A/routes.rs:70 |
| IMP-33 | Startup reconciles output, sealed source, plan/artifact generation, stale reservations and abandoned jobs. Scheduled terminal retention cleanup is absent. | Service | partial | S/recovery.rs:27, S/recovery.rs:139, docs/configuration.md:235 |
| IMP-34 | Success screen displays destination and hash. Refresh catalog before enabling navigation to dataset Admin, or start another job. | Owner | working | U/views/terminal.rs:72, crates/labello-ui/src/live/reduce_import.rs:327 |
| IMP-35 | Source limits cover file count/total bytes by transport, single file/chunk/descriptor sizes, path bytes/depth/component size, case/Unicode collisions, unsafe paths. | Service | working | S/types/capabilities.rs:45, S/source/browser.rs:13, S/source/validation.rs:1 |
| IMP-36 | Work limits cover active owner reservations, browser/build concurrency, validation workers and aggregate decoder memory, per-image pixels/bytes, selected images/categories/tasks, coverage entries, total/per-image annotations, keypoints, generated bytes/image, YOLO columns/line size, nesting, staged bytes and diagnostic examples/page sizes. | Service | working | S/types/capabilities.rs:45, C/import.rs:90, S/tests.rs:1931, S/tests.rs:1982, S/tests.rs:2504, docs/configuration.md:242 |

## 3. User journeys

All four journeys start in setup. Choose an advertised profile, name a new destination, declare provenance and the scope/exhaustiveness of ground truth, then register. Pick a server directory before registration or select a browser folder afterward. Configure the source namespace and descriptors, seal, inspect preflight, save decisions, resolve blocking diagnostics, acknowledge policy effects and commit the exact accepted plan. On success open Admin after catalog refresh. (U/views/source.rs:2, U/views/plan.rs:2, U/views/terminal.rs:72.)

| Profile | Decisions and observable result along that path |
|---|---|
| YOLO detect | Select one YAML, inspect train/val/test and keep usable splits. Map source class IDs to native classes and box workflows. A missing label file requires a coverage decision distinct from an existing empty label. Commit yields boxes with the selected workflow intent. (U/validation.rs:22, S/formats/yolo.rs:1, S/tests.rs:514.) |
| YOLO pose | Inspect the same split contract, read keypoint layout/names, choose box and skeleton outputs independently. With all-zero points, default retains the box and leaves skeleton coverage incomplete. Explicitly acknowledge preservation to retain an all-absent skeleton. (U/tests.rs:850, S/tests.rs:2164, S/tests.rs:2299.) |
| COCO instances | Choose instances JSON and an image under its exact image root, enter release/split. Review category boxes and crowd effects. Strict structure can block preflight. Opt into bbox compatibility only after reviewing its acknowledgement. Commit selected categories. (U/views/source.rs:206, U/validation.rs:642, S/formats/coco.rs:1.) |
| COCO keypoints | Choose keypoints JSON and local images. Optionally add matching instances JSON under the same release/split/group. Review source skeleton and box mappings before commit. Unpaired descriptors with identical annotation IDs remain distinct. (S/formats/coco.rs:791, S/tests.rs:1651, S/tests.rs:2020.) |

On duplicate paths, resolve normalized-name collisions and register a valid source. For duplicate image bytes the parser compares source facts; conflicting facts can still block even when memberships may merge. Exact repeated YOLO rows have a separate deduplication decision. An existing destination remains intact on collision. (S/tests.rs:468, S/tests.rs:618, S/tests.rs:2776, S/tests.rs:2918, U/validation.rs:598.)

On oversize selection, the browser can refuse before reading file contents. The server can still reject descriptor, decode, staging or output limits later. Inspect the safe failure or blocking report. Correct mappings for planning errors; replace/re-register the source under a fresh job if its sealed bytes must change. Result arrays, YAML aliases, excessive nesting and invalid compressed RLE have explicit rejection tests. (U/tests.rs:476, S/tests.rs:1614, S/tests.rs:1931, S/tests.rs:2964, S/tests.rs:2993, S/tests.rs:3022.)

Dismissing the picker reports selection cancellation and leaves the job. Cancelling the **job** releases its destination unless protected. Reload during upload loses live File objects: resume by import ID, reselect, rehash, register and send remaining ranges (see IMP-09). After a server restart, reload the job and follow its recovered lifecycle in section 5. (U/browser_upload.rs:49, U/orchestration.rs:654, U/orchestration.rs:794, S/recovery.rs:4.)

## 4. Backend interface

Paths below are relative to the API base. All require bootstrap-admin authorization. Job operations require ownership. Cookie-authenticated mutations require CSRF. Mutating commands use idempotency keys; the key and request hash bind replay to an actor and operation. Browse/inspect are POST reads. See A/routes.rs:1, A/control.rs:157 and docs/api.md:632.

| Method/path | Request → result | Handler |
|---|---|---|
| GET /import-capabilities | none → ImportCapabilities | A/routes.rs:41 |
| POST /import-roots/{root_id}/browse | BrowseServerImportRootRequest → ImportBrowsePage | A/routes.rs:50 |
| GET /imports | none → owned ImportJob array | A/routes.rs:70 |
| POST /imports | CreateImportRequest → ImportJob | A/routes.rs:118 |
| GET /imports/{id} | none → ImportJob including progress/recovery | A/routes.rs:95 |
| POST /imports/{id}/files/register | RegisterImportFilesRequest → RegisterImportFilesResult with accepted bytes and completion per file; 8 MiB JSON limit | A/routes.rs:1,235 |
| POST /imports/{id}/files/{file_id}/chunks | octet-stream, upload-offset, upload-length, digest (BLAKE3 of this chunk) → ImportChunkResult with acceptedOffset and complete | A/routes.rs:340, W/raw_import.rs:4 |
| POST /imports/{id}/source/browse | BrowseImportSourceRequest → ImportBrowsePage | A/routes.rs:422 |
| POST /imports/{id}/yolo-descriptor/inspect | InspectYoloDescriptorRequest → YoloDescriptorInspection | A/routes.rs:393 |
| POST /imports/{id}/seal | SealImportRequest → SealImportResult | A/routes.rs:471 |
| POST /imports/{id}/preflight | StartImportPreflightRequest → ImportJob | A/routes.rs:520 |
| GET /imports/{id}/plan | none → ImportPlan | A/routes.rs:564 |
| PUT /imports/{id}/plan | UpdateImportPlanRequest → ImportPlan | A/routes.rs:584 |
| GET /imports/{id}/diagnostics | ImportDiagnosticsQuery → ImportDiagnosticsPage | A/routes.rs:628 |
| POST /imports/{id}/commit | CommitImportRequest(planHash) → CommitImportResult | A/routes.rs:709 |
| POST /imports/{id}/cancel | CancelImportRequest → CancelImportResult | A/routes.rs:763 |

**Frontend port.** Preserve file selection/cancellation, relative paths, per-file metadata checks, incremental BLAKE3, per-chunk digest, credentialed fetch, CSRF, URL-component encoding and accepted-range checks. Check the whole selection's metadata before reading bytes. The existing ordinary folder uploader batches image ingestion into an existing dataset and starts an ingest job. The annotated import wizard uses a different picker and protocol. (U/browser_upload.rs:14, U/orchestration.rs:729, W/raw_import.rs:4, crates/labello-ui/src/folder_upload.rs:563.)

Port editable identity/token and descriptor validation, CSV splitting, category/geometry/task draft normalization, keypoint template defaults and field-local warnings, serialized task/review/schema construction, scoped seed confirmation, diagnostic acknowledgements and exact-request readiness. Alternatively return editable defaults and validation from a server draft endpoint. The server already owns descriptor parsing, image validation, normalized data, deterministic IDs, coverage semantics, diagnostics, plan hash and build. No JS YOLO/COCO parser is needed for parity. (U/state.rs:449,620, U/request_mapping.rs:11, U/validation.rs:7, U/validation_support.rs:101, S/formats/pipeline.rs:1, S/planning.rs:4.)

**Interface friction.** The wire file digest is optional but registration requires it. Exact COCO roots are represented by file references. The structured client facade and raw WASM chunk adapter expose different error/decoding paths. Preflight waits on work while holding the import-command lock; the browser cannot infer from a slow response whether an operation has finished. Separate long-operation admission from status reads in the rewrite. (A/routes.rs:235,520, U/views/source.rs:262, C/traits/datasets_imports.rs:116, W/raw_import.rs:42.)

## 5. State, concurrency & recovery

The five visible stages are Source, Configure, Preflight, Ready and Import. Running, Failure and Success are screens. Registration, upload, sealing, preflight, build, verification, commit and cleanup are wire progress phases. Registered/uploaded files, accepted bytes and processed images/objects have different denominators. Unknown wire values have explicit fallbacks. The UI polls open jobs during preflighting/building/verifying/committing at about 500 ms, suppresses duplicate status requests and pauses for auth recovery. Commit optimistically displays building before the server responds. (U/state.rs:128, C/import.rs:172,193, U/orchestration.rs:26,550, crates/labello-ui/src/live/reduce_import.rs:20.)

Import epochs invalidate in-flight work on auth changes, creation, recovery, reset and terminal outcomes. Picker and inspection results also carry request identity. Hydration rebuilds the draft from owned job data; stale responses must never re-enable commit or overwrite a newer selection. API controls persist source-reference mappings, seal and plan decisions and command replay. Public output retains a manifest and source-object ledger, while jobs, controls and reservations remain private. (crates/labello-ui/src/live/ownership.rs:399, crates/labello-ui/src/live/reduce_import.rs:134,327, U/state.rs:449, A/control.rs:83, S/control_store.rs:1, docs/import.md, “Persistence and recovery”.)

| Durable checkpoint at interruption | Recovery outcome |
|---|---|
| Registering/uploading | Retained active job can re-register and resume from durable offsets. Excess staged bytes are reconciled before continuing. (S/source/browser.rs:185, S/tests.rs:383.) |
| Sealed/preflighting/awaiting decision | Failed preflight can return to sealed. Interrupted preflight can return to awaiting decision with matching artifacts, otherwise sealed. A retained accepted plan still needs its matching source generation. (S/planning.rs:4, S/recovery.rs:27, S/tests.rs:806.) |
| Building/verifying | If matching output is published, recover success. Otherwise discard interrupted output and recover to valid decision artifacts or sealed source. A build error before publication may leave failed. (S/recovery.rs:27, S/publication.rs:103.) |
| Committing | Recognize a matching destination or verify, check output seal/reservation and publish no-replace. Fail recovery on inconsistent output. (S/recovery.rs:27, S/tests.rs:653,687.) |
| Succeeded/failed/cancelled/expired | Successful retries still bind plan hash. Failed work can be cancelled. Startup expires abandoned non-protected jobs and releases orphan reservations. Retention cleanup exists separately; production has no periodic scheduler. (S/recovery.rs:4,139, S/tests.rs:737,776,840, docs/configuration.md:235.) |

## 6. Tests that encode the contract

| Contract | Assertions to preserve |
|---|---|
| Production end-to-end | All four profiles publish atomically and remain accessible after restart; server-directory import reaches publication. crates/labello-api/src/tests/imports.rs:2,1128. |
| Source and transfer | Sequential offsets, digest/replay, journal repair, bad final digest, traversal/collisions, copied-source mutation, symlinks/hardlinks, pinned root, paginated source browser. S/tests.rs:310,383,468,544,3065,3141,3242,3320. Encoded request paths and invalid response offsets: W/raw_import.rs:112. |
| Parsing and limits | Missing labels, result arrays, pairing and unpaired identity, bounds tolerance, zero poses, cumulative descriptor/staging quota, cancellation/worker cap, aliases, compressed RLE. S/tests.rs:514,1056,1614,1651,1931,1982,2020,2164,2299,2504,2964,3022. |
| Native output | Four-profile replay equality, manual targets and stats, derived geometry provenance, versioned transform parameters, exact output totals, coverage scope. S/tests.rs:240,914,984,1161,1247,1294,1397,1793,1905. |
| Crash consistency | Owner cancellation, no-replace collision, published/unpublished commit recovery, protected phases, wrong hash, mixed generation, expired jobs, reservation rollback. S/tests.rs:585,618,653,687,737,776,806,840,894. |
| Frontend decisions | Inline errors on every conflicting owner, parameter errors, profile-specific warnings, scoped seed confirmation, early size checks, task/schema restoration, paired descriptors, usable splits. U/tests.rs:290,327,352,429,462,476,634,771,908,968. |
| UI and async contract | Auth gating, stale epochs and terminal polls, hydrated recovery, rejected-plan edits, stage/activity semantics, readiness and opaque picker selections. crates/labello-ui/src/ui_tests/suites/import.rs:109,179,208,266,322,527,667,740,847. |

## 7. UX issues, bugs, gaps

- **Resume near the file-count cap.** With cap N and an already registered folder of more than N/2 files, a fresh registration of that folder exceeds the storage check on existing plus incoming files before collision detection. The API invokes reconciliation only for a path collision. This is a static reproduction argument; no runtime test was run. (S/source/browser.rs:13, A/routes.rs:267, A/control.rs:55.)
- **Recovery requires remembering an ID.** The shell exposes a text field even though the API lists owned jobs. Missing recovery metadata forces restart. Browser reselection repeats full-file hashing, and the UI registers the entire selection in one bounded JSON body. (U/views/shell.rs:77, U/browser_upload.rs:80, U/orchestration.rs:729, A/routes.rs:70,235.)
- **Cancellation competes with busy state.** The running button depends on both server can-cancel and local idle state. Preflight holds a command lock across parsing. A cancel action cannot be assumed to interrupt any currently displayed phase merely because storage supports cancellation. (U/views/terminal.rs:21, A/routes.rs:520,763, S/tests.rs:2504.)
- **No-progress response risk.** The raw adapter accepts an unchanged offset with complete=false. The reducer dispatches the next incomplete chunk. A repeatedly malformed or incompatible response can repeat work without progress. This is a client robustness finding, not a demonstrated production-server response. (W/raw_import.rs:71, crates/labello-ui/src/live/reduce_import.rs, ImportChunkUploaded arm, U/orchestration.rs:794.)
- **Product limits.** New dataset only. No merge, prediction/prelabel import, snapshot restore, segmentation output, archives or remote downloads. Validating a COCO mask can affect acceptance without creating mask annotations. One process owns the datasets root. Official-scale COCO operation is unqualified; the default selected-image limit is 10,000. (C/import.rs:13, S/formats/coco.rs:642, S/tests.rs:1614, S/types/capabilities.rs:78, docs/import.md, “Operational boundaries”.)

## 8. Rewrite recommendations

1. Put the owned job list and a durable job URL in the first release. Show the next recoverable action, last server-confirmed progress and any required folder reselection. Preserve the fail-closed recovery-contract gate. (A/routes.rs:70,95, U/views/shell.rs:77.)
2. Keep the existing offset/digest upload contract initially. Add an explicit resume/status operation keyed by stable file identity, bounded registration batches and a check for positive progress on nonempty chunks. Move incremental hashing off the rendering thread. Test lost acknowledgements, reordered selection, empty files, count-cap reselection and a reload in Chromium. (S/source/browser.rs:1,72, A/control.rs:55, U/browser_upload.rs:80, W/raw_import.rs:71.)
3. Expose a versioned editable plan schema with allowed source/target transformations, typed parameters, defaults, field errors and stable diagnostic IDs. The server should return a draft revision and accepted plan hash. Keep instant local feedback for simple fields. Recompute semantic readiness server-side after edits and require the exact accepted revision at commit. Preserve per-category workflow intent, coverage and derived/pending provenance. (U/validation.rs:90, U/request_mapping.rs:11, C/import.rs:812,985, S/planning.rs:164.)
4. Return a durable operation handle promptly for expensive commands. Present cancellation as pending until acknowledged, and disable it at the protected publication boundary. Polling is sufficient for parity if it survives reload, backoff, auth changes and out-of-order responses. (A/routes.rs:520,709, S/recovery.rs:4, U/orchestration.rs:26.)
5. Add a format only through an explicit versioned profile with its own descriptor, capabilities, parser fixtures and normalized geometry contract. Add task types only when schema editing, coverage, workflow initialization, replay and publication verification exist end to end. Keep unknown variants non-actionable in older clients. (C/import.rs:13, S/formats/pipeline.rs:1, S/formats/planning/geometry.rs:1, S/builder/verification.rs:1.)
6. Make replay equality, owner authorization, bounded resource use, no-replace publication and privacy release gates. Test actual interrupted uploads and commit recovery independently of wizard tests. Log safe counts/codes and route templates; omit credentials, filenames, source paths and annotation content. (S/tests.rs:240,618,687,1982, U/tests.rs:137, docs/operations.md, “Dataset import”.)

## 9. Open questions for the product owner

1. Should recovery be possible without saving a job ID? **Yes.** Show the existing owned-job list with resume and cancellation actions. (A/routes.rs:70, U/views/shell.rs:109.)
2. Should reselection be sufficient to resume any folder inside advertised limits? **Yes.** Make reconciliation precede aggregate admission checks for already registered files; retain fresh digest verification. (S/source/browser.rs:13, A/control.rs:55.)
3. Should the new UI expose every compatibility option? **Yes, within its applicable profile.** Keep strict defaults and show the concrete coverage or provenance consequence beside each exception. (U/validation.rs:575, S/tests.rs:2299.)
4. Should the rewrite add dataset merge, remote fetch, predictions or masks? **Defer each pending its own product and persistence contract.** Preserve the current ground-truth-only four-profile scope for parity. (C/import.rs:13, S/formats/coco.rs:642, S/tests.rs:1614, docs/import.md, “Operational boundaries”.)
5. What should “cancel” promise? **Acknowledge a request and report the durable outcome.** Allow withdrawal through interruptible work, and explain the protected commit phase before publication. (S/recovery.rs:4, A/routes.rs:763, U/views/terminal.rs:21.)
6. Is official-COCO-scale operation a launch criterion? **Use configured production limits for rewrite acceptance.** Treat a larger target as a separate measured requirement covering ingest, indexing and downstream assignment/statistics. (S/types/capabilities.rs:78, docs/import.md, “Operational boundaries”.)
