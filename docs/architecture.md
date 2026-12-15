# Architecture

Labello separates pure workflow policy, filesystem transactions, HTTP access
and the web client. Runtime procedures are in [operations](operations.md).

## Dependency direction

Internal dependencies are intentionally acyclic:

| Package | Depends on |
| --- | --- |
| `labello-domain` | None |
| `labello-contract` | None. Wire types for the web client |
| `labello-storage` | `labello-domain` and `labello-contract` |
| `labello-inference` | `labello-domain` |
| `labello-wire` | `labello-domain`. DTO and schema types only |
| `labello-api` | The domain, storage, wire and contract crates |
| `labello-server` | The API, domain, storage and inference crates |
| `apps/labello-web` | The generated contract, over HTTP |

Domain code cannot depend on HTTP, filesystems, browser APIs, or UI types.
Storage uses the contract's command types and cannot depend on `labello-wire` or the API. The executable apps
compose existing crates rather than own workflow policy.

## Domain

`labello-domain` owns shared identifiers, persisted event/state shapes, pure
validation, replay, and workflow transition policy.

- `state/` exhaustively replays the event log into `ImageState`.
- `task/`, `review/`, and `migration/` own pure transition and digest policy.
- versioned wire types and upcasting remain separate from current in-memory
  models.

Domain policy answers whether a transition is valid and what it means. It does
not authorize an HTTP actor, acquire a lock, or write an event.

## Storage

`DatasetRepository` is the filesystem capability facade used by API and
storage workflows. `repository/` owns layout, validated paths, config/index
I/O, event append/load, replayed caches, snapshots, artifact migration, locks,
and cache lifecycle. Repository clones share one process-local parsed image
index; `save_images_index` serializes durable publication with replacement of
that cached value.

Claims, displays and commands share a read-only catalog keyed by image ID.
Each lookup validates the committed configuration, including role grants.
Reuse requires both an equal configuration and the same parsed index instance.
Republishing the index therefore refreshes the catalog even if only paths or
image metadata changed. The catalog and the [annotation queue index](assignment.md#runtime-consistency)
live only in the repository process and require no migration or backup.

Polling, daily activity and statistics reads share per-image summaries with
Inspect. The ordered index consumes these summaries and caches the most recent
grid directory, including display-order aspect ratios. Image events invalidate
affected rows and the directory. Catalog changes rebuild the index. Daily
activity reuses unchanged per-image counts within the same UTC day. Statistics
summaries omit contributor histories and time series when copying a snapshot.

Assignment modules own storage transaction policy:

```text
load and authorize
  -> acquire the per-image process-local lock
  -> reload exact current state
  -> validate and simulate the complete event batch
  -> append events
  -> replay/update the rebuildable cache
  -> invalidate derived caches
```

`review_history` owns the shared process-local previous-review projection,
bounded initialization, sequence-aware observations, and reviewer/task commit
guards. Assignment transactions publish observations
at the durable event boundary. Image-index membership changes invalidate the projection;
explicit repair invalidates the projection. The assignment reopening transaction
uses this projection only for the cross-image latest-review check and validates
the target image exactly.

Per-image `events.jsonl` remains authoritative. `state.json` and statistics are
derived caches. The complete on-disk authority, compatibility, and repair
contract is documented in [`persistence.md`](persistence.md).

`ImportService` is the import capability facade. Its modules separately own
job limits and recovery, source registration/sealing, profile parsing,
intermediate representation, semantic validation, planning, build,
verification, no-replace publication, and durable API control records. See
the [dataset import documentation](import.md).

## API

Transport DTOs do not become storage or domain policy types.

The API owns the external trust boundary:

- route and body-limit assembly;
- session, CSRF, CORS, OAuth, and dataset-role authorization;
- validation and conversion of untrusted transport inputs;
- orchestration of domain policy and storage transactions;
- safe response and error mapping.

API import handlers do not perform raw durable control-file I/O. They use the
storage-owned import control store through `ImportService`.

The deployment-readiness handler is a narrow API trust boundary. It reports
the compiled release identity and performs non-mutating dataset-root and
authentication-store probes. It does not own deployment, backup, rollback, or
service-control policy.

The maintained route, authorization, transport, error, and compatibility
reference is [`api.md`](api.md).

## Release and deployment tooling

`tools/labello-deploy` is an operational Rust tool outside the product crate
dependency chain. It owns the guest-level deployment transaction, including
the host lock, durable journal, release and configuration generations, full
data backup, readiness admission, rollback, and boot recovery. Product storage
does not call it, and it does not reach into storage-private artifacts. It
treats the complete configured `datasetsRoot` as one opaque backup unit.

The release and deploy workflows package and attest artifacts, then call the
tool through the read-only `verify-release` command and the transactional
`receive` and `status` commands. They do not reproduce its release-inventory or
mutation policy. Systemd user services and Caddy are adapters at the process
and network boundaries. See [`deployment.md`](deployment.md).

## Web client

`apps/labello-web` is a static Svelte bundle that calls `/api` on its own origin. One
coordinator per tab owns leases and work commands. Editors change drafts, and browser
storage is a recovery convenience. See [UI implementation](ui-ownership.md).

## Public facades

The following facades are intentional:

- `DatasetRepository`: required across storage workflows and by the API;
- `ImportService`: required by import routes and startup recovery;
- crate-root domain, wire and storage exports: established public paths covered by
  contract tests.

Remove a facade only when repository-wide caller search, downstream API review,
and contract tests show it has no compatibility purpose. Do not add parallel
generic repository, dependency-injection, event-bus, reducer-registry,
workflow-engine, or client-side domain-model frameworks without a separately
demonstrated need.

## Detailed ownership references

- [Workflow policy](workflow-policy.md)
- [`import.md`](import.md)
- [`ui-ownership.md`](ui-ownership.md)
- [Event history and compatibility](event-history.md)

## Prelabel execution

`labello-inference` owns image preprocessing, the supported YOLO tensor contract,
decoding and native ONNX execution for the server. `labello-storage::prelabel` owns
managed acquisition, durable derived results, runs, signing and reset generations
through an injected runner. The server app provides the bounded child-process
runner; API maintenance prepares work from each workflow's administrator-selected
configuration. Unseen work refreshes under that configuration while displayed and
started work keeps its captured hints and provenance.

The browser consumes prepared work items and submits accepted suggestions; it has
no inference worker, model delivery or personal configuration. Pure IoU policy
stays in the domain. API acceptance verifies signed evidence before the assignment
transaction commits provenance. Historical browser-reported evidence remains
readable without being treated as server execution.

## Generated HTTP contract

`labello-contract` owns wire DTOs for the bundled client. It depends on serde
and schemars 0.9. The domain crate continues to own disk schemas with schemars
0.8. The API's `handlers::registration::documented_routes` mounts the same aide registrations
for production and for the [OpenAPI generator](../crates/labello-api/src/bin/generate-openapi.rs).
Register each new operation with `api_route` in that function using aide's
method routers. Register explicit HEAD when its behavior differs from GET.
The generator represents Axum's implicit HEAD with bodyless responses.
Remove migrated method/path pairs from the [legacy inventory](../crates/labello-api/legacy-operations.txt).
Route registration receives no application state. Import upload registration takes
only its body-limit layer. Keep configuration checks in handlers or middleware so
the operation inventory is the same in every configuration.
Only the legacy pairs retain legacy error bodies. The workspace tests probe the
production router's allowed methods for every mounted path template.
Use decimal strings for full-width integer counters. JSON integers must have
a known safe width or explicit bounds within the JavaScript safe integer range.

## Annotation kind registry

The domain registry identifies an editor payload by kind ID and revision.
Box and skeleton share object receipts, Overview confirmation and terminal
evidence. Preparation uses a small footprint for a single positioned landmark.
Export and migration use their own bounds policies because they have different
requirements at image edges. Conversion descriptors identify the frozen guide
order and companion policy. The manifest lists compiled operations before
dataset configuration and authorization checks.

Two design probes illustrate what another entry would need. An open polyline
would allow a partial one-vertex draft, require at least two vertices for a
final object and use its vertex envelope for focus. Its format adapters and
scoring rule would need explicit registration. An image classification answer
would use Overview alone, have no spatial bounds and need an explicit terminal
answer or verified empty evidence. Unknown IDs and payload revisions resolve
to typed unsupported reasons. Both probes stay outside the compiled registry.

Dataset repositories and the import, export, ingest and prelabel workers publish
small invalidations through the API state's bounded broadcast channel. File
replacement, parent-directory sync and notification finish together even if the
request is cancelled after publication starts. A directory-sync error still
invalidates the visible replacement. The stream carries no durable workflow
history. Reconnecting clients reconstruct state with authorized resource reads.

The workspace command handlers authenticate a per-document handle against the
current session. Storage owns claim eligibility and checks the exact assignment
and private binding under the image lock. Its takeover transaction preserves
actor history across tabs. See [workspace lease bindings](persistence.md#workspace-lease-bindings).
