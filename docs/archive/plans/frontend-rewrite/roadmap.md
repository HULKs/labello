# Frontend rewrite delivery roadmap

## Summary

Deliver 48 single-agent PRs and activate the rewrite in one maintenance window. The release unit includes the Svelte bundle, Rust server, configuration generation and v4 writer. Production stays on its current release until admission. Each package is independently reviewable against its declared base. P4 packages prepare the exact deployable artifact before the window. Only the release operator touches production.

[Decisions](decisions.md) take precedence over earlier proposals in the [backend design](backend-architecture.md), [completion design](completion-balancing.md) and [inventory](inventory/00-index.md). In particular, completion scheduling applies to existing datasets at cutover, and the same window activates v4. No migration of egui browser drafts. A6 permits removal of legacy routes and client DTOs without compatibility shims. Every production dataset must remain loadable through the one-way migration. A1 keeps independent scoring and pair progress as secondary measures.

## Phases and gates

| Phase | Entry | Exit evidence |
|---|---|---|
| P0, establish baseline | Record common base, product decisions and test equipment | 01–02 produce capability/route/role ledger, Rust serialization, replay, renderer and journey fixtures, and reproducible defect witnesses. Capture old release latency/RSS, dataset shape and device results. Agree measurable 100k budgets on deployment hardware before optimizing. |
| P1, prove the boundary | Baseline fixtures available | 03–05 run a real command end to end using the production router and generated client. Schema drift is fatal. Share tagged fixtures, lock order, private control versions and intended feature module registrations. 06–07 can fix verified backend defects concurrently on v3. |
| P2, build feature tracks | Green P1 slice. 27 and 47 require the design pass specification. | Every retained feature has a real backend, generated operation and consumer test. Fixture-driven UI work may begin on contract examples while its server PR is open. Join both heads before live acceptance. 17, 18, 47 and 48 pass interrupted upgrades, conversion recovery and A6 replay comparisons on copies. No new historical facts written on production. |
| P3, qualify the combined candidate | Feature tips independently verified and integrated | 41–44 close parity, capacity, accessibility, hardware, security and release-transaction evidence. Independent review and user testing identify exact SHAs. Any unresolved gate blocks release. |
| P4, retire and switch | P3 gates passed and release owner available | Review 45–46 and rerun affected gates on the deletion candidate, rehearse the final artifact and restore, notify users, execute one transaction. Record admitted release identity or restored backup and previous release identity. |

## Work packages

The table assigns the accountable implementer. Dependencies are package IDs. In the details, capability ranges identify inventory rows to examine under the cited decisions, including deliberate drops. Package 01 records the exact disposition of each row. A package with no D-number adds or preserves behavior without owning an inventory defect. Every D-number starts with its P0 witness and ends with the corrected assertion enabled in CI.

| ID | PR title | Track | Owner type | Depends on |
|---|---|---|---|---|
| 01 | Parity ledger and fixtures | baseline | Astra 6.2 High | - |
| 02 | Defect witnesses | baseline | Astra 6.2 High | 01 |
| 03 | Contract generator and router ownership | contract | Astra 6.2 High | 01 |
| 04 | Live work-item slice | contract | Astra 6.2 High | 02 03 |
| 05 | Svelte scaffold and scenario harness | frontend | Opus 5.5 High + /frontend-design | 03 04 |
| 06 | Export split and snapshot event cut | baseline fixes | Astra 6.2 High | 02 |
| 07 | Browser source readmission | baseline fixes | Astra 6.2 High | 02 |
| 08 | Work acquisition and tab leases | 2a | Astra 6.2 High | 05 |
| 09 | Command coordinator on server | 2a | Astra 6.2 High | 08 |
| 10 | Review and visit projections | 2a | Astra 6.2 High | 09 |
| 11 | Commit notifications and session SSE | 2b | Astra 6.2 High | 05 |
| 12 | Durable job resource and ingest | 2b | Astra 6.2 High | 11 |
| 13 | Import draft and commit adapter | 2b import | Astra 6.2 High | 07 12 |
| 14 | Export and snapshot delivery adapters | 2b export | Astra 6.2 High | 06 12 |
| 15 | Kind and conversion descriptors | 2d | Astra 6.2 High | 05 |
| 16 | Template pins and pose draft codecs | 2d | Astra 6.2 High | 15 |
| 17 | Resumable v4 upgrade | 2d | Astra 6.2 High | 16 |
| 18 | In-place conversion jobs | 2d | Astra 6.2 High | 09 12 17 |
| 19 | Server prediction adapters | 2b inference | Astra 6.2 High | 12 16 |
| 20 | Ordered inspection and timeline | 2c | Astra 6.2 High | 11 |
| 21 | Statistics and streak reads | 2c | Astra 6.2 High | 11 |
| 22 | Incremental completeness | 2c | Astra 6.2 High | 11 15 |
| 23 | Claim order and yield suggestions | 2c | Astra 6.2 High | 08 22 |
| 24 | Prospective focus windows | 2c | Astra 6.2 High | 21 23 |
| 25 | Atomic configuration and schema copy | 2e | Astra 6.2 High | 05 |
| 26 | Enrollment, presence and tutorial media | 2e | Astra 6.2 High | 11 25 |
| 27 | Design system and action catalog | frontend design | Opus 5.5 High + /frontend-design | 05, A3 and `design/design-system.md` |
| 28 | Shell, routes and identity | frontend shell | Opus 5.5 High + /frontend-design | 27 |
| 29 | Draft storage and browser command coordinator | frontend state | Opus 5.5 High + /frontend-design | 05 08 |
| 30 | SVG viewport and box tool | frontend canvas | Opus 5.5 High + /frontend-design | 15 27 |
| 31 | Pose tool and comparison renderers | frontend canvas | Opus 5.5 High + /frontend-design | 16 30 |
| 32 | Annotation workspace | frontend work | Opus 5.5 High + /frontend-design | 09 23 28 29 31 |
| 33 | Review workspace | frontend review | Opus 5.5 High + /frontend-design | 10 28 29 31 |
| 34 | Conversion panel and migration workspace | frontend migration | Opus 5.5 High + /frontend-design | 18 28 29 31 |
| 35 | Inspect grid, table and return | frontend inspect | Opus 5.5 High + /frontend-design | 20 28 30 |
| 36 | Statistics and completeness | frontend stats | Opus 5.5 High + /frontend-design | 21 22 28 |
| 37 | New dataset and import panels | frontend import | Opus 5.5 High + /frontend-design | 13 25 28 |
| 38 | Export and snapshot panels | frontend export | Opus 5.5 High + /frontend-design | 14 28 |
| 39 | Predictions and Activity | frontend jobs | Opus 5.5 High + /frontend-design | 19 28 |
| 40 | Administration, settings and tutorial | frontend admin | Opus 5.5 High + /frontend-design | 25 26 28 29 31 47 |
| 41 | Integrated parity and security journeys | integration | Astra 6.2 High | 24 26 32 33 34 35 36 37 38 39 40 48 |
| 42 | Capacity and latency qualification | integration perf | Astra 6.2 High | 20 22 23 30 32 35 36 |
| 43 | Accessibility and physical input qualification | integration QA | Astra 6.2 High | 41 |
| 44 | Release transaction and rehearsal tooling | release | Astra 6.2 High | 28 48 |
| 45 | Retire old production entry points | cutover candidate | Astra 6.2 High | 41 42 43 44 |
| 46 | Operator handoff and release documentation | cutover | Astra 6.2 High | 45 |
| 47 | Class-color validation and cutover migration | 2e | Astra 6.2 High | 17 25, A3 and `design/design-system.md` |
| 48 | Legacy-kind cutover migration | 2d | Astra 6.2 High | 10 14 18 19 21 47 |

### How to verify a package

Run `./scripts/verify.sh changed origin/main` for a main-based PR or `./scripts/verify.sh changed <base-sha>` for a stack. Apply every selected profile in [verification](../../../verification.md). Require hosted Testing on the current head. Each package also names the following focused checks. The web commands are proposed scripts that 05 must install and wire into CI. Keep baseline witnesses for the old product. Under A6, review tests that pin only retired egui or legacy-client behavior for one targeted fix round, then record remaining weaknesses as non-blocking notes. Data preservation, current behavior and security still require passing evidence.

| Key | Required check |
|---|---|
| R | Run `cargo test --locked -p <affected-crate>` for each affected crate and its focused witness. Contract changes regenerate OpenAPI/TS, diff checked-in artifacts, and run producer/consumer fixtures. |
| H | Use production Axum with disposable roots and real cookie, role and CSRF middleware. Assert success, denied/revoked access, malformed input, limits, safe errors and diagnostics redaction. |
| P | Use historical fixtures and compare authoritative event prefixes, derived state, revisions and private controls across injected interruption, retry, concurrent writers and restart. Apply relevant schema/storage manual checks. |
| X | Run `cargo test --locked -p labello-storage export::round_trip` with a fresh artifact path, then the pinned offline reader check in verification.md. Exercise both profiles, archive integrity, HEAD/GET, retention and restart. |
| W | From apps/labello-web run `npm ci`, `npm run check`, `npm run test:unit` (Vitest, role/name and MSW), and `npm run build`. Test empty, failed, stale, revoked and delayed results as applicable. |
| L | `npm run test:e2e` in apps/labello-web runs the package journeys with Playwright and a disposable real Axum process. Use the release frontend, fresh cookies/IndexedDB and isolated origins. Mock-only coverage cannot pass this gate. |
| V | Exercise applicable viewport/DPR, real zoom, larger text, keyboard and focus matrix in ui-design-guidelines.md. Compare synthetic named scenarios against legacy kittest/inspector evidence. Retain privacy-safe evidence only. |
| K | Run `cargo test --locked --release -p labello-api nine_client_polling_performance -- --ignored --nocapture` on baseline and candidate, plus the 100k workload in 42. Port its route driver before retiring legacy operations. |
| G | `./scripts/verify.sh docs`, local links/anchors, `git diff --check`, content review against final code and operations walkthrough. |

Persistence letters follow A2. **A** means no new disk format, **B** versioned private controls, **C** lease/retry bindings and **D** v4 or compatibility-sensitive history. High-risk labels also cover security, import/export, snapshots, deployment and destructive cleanup regardless of format. For browser packages the letter denotes the authority or private state exercised.

### Package acceptance

#### 01 · Parity ledger and fixtures

**Scope** — inventory/*, API/storage test fixtures.

Give every capability and each of the 109 method/path rows a keep/change/drop/defer disposition, role, caller, fixture and successor test. Include operator-only readiness/repair and historical read-only evidence. Pin base SHA, supported browsers and old build.

**Verify** R · **Persistence** A · **High risk** no · **Trace** F1 C1 T1 API-001..109.

#### 02 · Defect witnesses

**Scope** — test fixtures in existing crates and browser harness.

For every D01–D19 capture the failing assertion, setup, current result and intended result on the pinned baseline. Use deterministic barriers for races. Keep known failures isolated from required CI until the fix enables the same assertion. If a witness passes, resolve the discrepancy before changing behavior.

**Verify** R B · **Persistence** A · **High risk** no · **Trace** F1 D01–D19.

#### 03 · Contract generator and router ownership

**Scope** — Cargo.toml/Cargo.lock, crates/labello-contract, labello-api, generator, CI.

Domain-independent wire DTOs and aide registrations emit deterministic OpenAPI and TS. Drift, an uncovered operation or unsafe integer fails CI. Preserve disk schemars output. Test camelCase unions, limits, omitted values, redirect Location, binary/HEAD/304 and safe extractor/404/405/CSRF errors with requestId.

**Verify** R H · **Persistence** A · **High risk** yes · **Trace** F3 F11 A2 API-001..109.

#### 04 · Live work-item slice

**Scope** — API work router, storage assignment, server composition.

On disposable data the production middleware and repository execute claim → display → command. Stale revision conflicts, duplicate submission returns original receipt, GET does not mark seen. Record real responses for MSW. OAuth callback navigates and generated client has no retired rejection dispatcher.

**Verify** R H · **Persistence** C · **High risk** yes · **Trace** F8 F3 T1 D14 ASN-12 CNV-28.

#### 05 · Svelte scaffold and scenario harness

**Scope** — apps/labello-web (proposed), frontend manifest, lockfile, CI.

Svelte 5/TS/Vite uses generated operations, same-origin dev proxy, Vitest and named MSW cases. A Playwright test drives 04 against real Axum including stale response. Dev scenarios absent in production bundle. Classifier runs locked frontend checks on changed paths.

**Verify** W L · **Persistence** A · **High risk** no · **Trace** F2 F3 F4 T1 CST-20.

#### 06 · Export split and snapshot event cut

**Scope** — storage/export, repository/snapshots.

Reject overrides on single-membership images, accept real conflicts. Inject an append between capture steps and prove archived state replays from the identical locked bytes per image. Document cross-image timing.

**Verify** R X P · **Persistence** A · **High risk** yes · **Trace** D01 D02 EXP-01..25.

#### 07 · Browser source readmission

**Scope** — storage/import registration.

Resume a folder above half capacity without double-counting. Changed bytes fail digest checks and new entries still obey aggregate limits.

**Verify** R P · **Persistence** B · **High risk** yes · **Trace** D03 IMP-07 IMP-32.

#### 08 · Work acquisition and tab leases

**Scope** — storage/assignment, private bindings, work API.

Foreground and prefetch return claimed/empty/blocked/retryLater. Actor/session-bound token plus generation fences late leave, duplicated tabs and stale takeover. Missing binding fails closed and actor visit history survives. Exercise lost claim and expiry.

**Verify** R H P · **Persistence** C · **High risk** yes · **Trace** F6 F8 D05 D06 ASN-04 ASN-12.

#### 09 · Command coordinator on server

**Scope** — storage assignment/repository commands, API work module.

Check actor, target and request fingerprint before replaying a receipt. Crash between intent, append and receipt repairs to exactly one effect. After submit, next claim may fail independently. Concurrent stale revisions never score twice.

**Verify** R P H · **Persistence** C · **High risk** yes · **Trace** F8 A2 ASN-12 ASN-20.

#### 10 · Review and visit projections

**Scope** — domain/review, storage visits, API feedback.

Project immutable source, capabilities, Previous/forward and self-review exception at one cut. Unchanged approves, correction starts required new pass. Project converted work as current items with the previous effective decision and per-version receipts. Claim and complete an item without a legacy revision lease. Reopen exposes reason, actor, time and action to next reviewer and original annotators.

**Verify** R P H · **Persistence** C · **High risk** yes · **Trace** F8 D15 REV-11 REV-16 REV-20..25 ASN-21.

#### 11 · Commit notifications and session SSE

**Scope** — repository publication paths, API events, server.

Publish bounded coalesced notices after durable effects, keep pre-rename dirty marks, reconcile uncertain rename. Restart/gap forces refetch. Revocation/expiry suppresses even presence counts. Slow consumers never block writes. Include repair/index changes and lease expiry.

**Verify** R H · **Persistence** A · **High risk** yes · **Trace** F7 A2 AUTH-21 AUTH-23.

#### 12 · Durable job resource and ingest

**Scope** — storage private job controls, ingest, server supervisors, jobs API.

Common envelope exposes creator, scope, progress, recoverable action, diagnostics and acknowledged cancellation. Restart ingest from stable input, request reselection when required. Creator-only import, dataset-authorized others. Test admission races, expiry and terminal restart.

**Verify** R H P · **Persistence** B · **High risk** yes · **Trace** F7 A2 ADM-27..28 IMP-32.

#### 13 · Import draft and commit adapter

**Scope** — storage/import, import API.

Four profiles and both transports retain strict defaults, sparse compatibility options and authority overrides. Versioned dry run emits field errors and counts. Commit pins revision/hash, rejects stale drafts and recovers no-replace publication. File identity, batch registration and resume have typed operations.

**Verify** R H P · **Persistence** B · **High risk** yes · **Trace** U1 IMP-01..36.

#### 14 · Export and snapshot delivery adapters

**Scope** — storage/export and snapshots, API downloads.

Both YOLO profiles round-trip. Shared admin jobs name creator/cancel target. Stream ZIP with one checksum pass per download, bounded diagnostics, summary-only lists. Idempotent snapshot creation recovers published manifest after lost ack. Whole-directory and member downloads preserve paths.

**Verify** R H X P · **Persistence** B · **High risk** yes · **Trace** U1 F7 EXP-01..25.

#### 15 · Kind and conversion descriptors

**Scope** — domain task registry, wire manifest, per-kind adapter registration.

Box and pose declare schema revision, bounds, evidence, review, scoring, import/export/inference support. Missing adapters give reasons, unknown kind lists read-only. Exercise polyline and classification as test-only probes. Register conversion cardinality, frozen selection, dispositions and companion policy.

**Verify** R P · **Persistence** A · **High risk** yes · **Trace** F9 SKL-01..36 MIG-01.

#### 16 · Template pins and pose draft codecs

**Scope** — domain versioned wire, replay, config and schema fixtures.

Stable structural revisions require explicit mappings for used templates. Label/color edits preserve slot identity. Assignments pin revision. Four slot states survive Skip and cross-worker replay. Never infer absent from unanswered. Ambiguous historical layout stays read-only. Stage v4 writers behind upgrade.

**Verify** R P · **Persistence** D · **High risk** yes · **Trace** A2 F9 D09 SKL-06 SKL-35.

#### 17 · Resumable v4 upgrade

**Scope** — storage repository migration journal, snapshot references, operator verifier.

Upgrade v2 through existing v3 path, then v4. Interrupt every publication step. Rebuilt caches match every historical prefix, IDs and digests survive. Preserve legacy keybindings, config, index and old snapshots. New snapshots resolve all template and conversion references. Mixed roots resume without duplicate writes.

**Verify** R P · **Persistence** D · **High risk** yes · **Trace** A2 SKL-06 MIG-01 CST-03.

#### 18 · In-place conversion jobs

**Scope** — storage migration, domain conversion events, jobs API.

Freeze guide versions and reserve output IDs. Source annotation continues, changed guide conflicts require reconciliation. One output or audited exclusion per guide, companion writes atomic, companion review independent. Cancel/restart retains committed provenance. Exact digest reconfirmation only emits receipt. Accept current items from a converted migration pass, retaining guide identity, completed dispositions, exclusions and outstanding work.

**Verify** R H P · **Persistence** D · **High risk** yes · **Trace** U1 F9 A2 MIG-01..33.

#### 19 · Server prediction adapters

**Scope** — storage prelabels, labello-inference, server and API.

Box and pose batch dry runs show reuse, blockers and run-specific pause scopes. Fence stale generation, preserve signed original after display, allow manual work on failure. Supply 48 with historical trust fixtures and preserve the distinction between browser-reported and server-executed provenance in current records. Route/schema assertions replace absent evidence endpoints in docs.

**Verify** R H P · **Persistence** B · **High risk** yes · **Trace** F7 U1 D17 PRE-01..25.

#### 20 · Ordered inspection and timeline

**Scope** — storage read index, inspect API.

Seek on normalized sort tuple and image ID. Bind cursor to filters, dataset and generation. Bound count cache and page sizes. Same-event actor/action/UTC filters, workflow-class filter, hash and alias search work. Member timeline uses pinned sequence, admin detail checks grants. Reads append nothing.

**Verify** R H · **Persistence** A · **High risk** yes · **Trace** F8 D13 INS-01..24.

#### 21 · Statistics and streak reads

**Scope** — storage/stats, stats API.

Server UTC day rollover updates dataset header without a write. Replace unused daily endpoint. Return exact ranked pages, tie count, range opening balance, units, policy and freshness. Revocation changes accessible aggregate; unavailable differs from zero.

**Verify** R H · **Persistence** A · **High risk** yes · **Trace** D18 D19 AUTH-24..25 STA-02..22.

#### 22 · Incremental completeness

**Scope** — domain state/export, storage completion projection and progress API.

Match full replay for every enabled workflow including verified empty, excluded, repair and unknown. Mutually exclusive image buckets reconcile to indexed count. Last-blocker annotation/review rows reconcile to one-remaining bucket. Delta racing cold scan/config rebuild cannot double count. Export subset readiness stays separate.

**Verify** R P · **Persistence** A · **High risk** yes · **Trace** A1 F9 STA-03 STA-24 ADM-23.

#### 23 · Claim order and yield suggestions

**Scope** — domain ranking, storage assignment, session preferences.

All datasets default to fewest remaining, ready terminal Overview, least task work then ID, outside coverage last. Never veto via legacy imbalance. Sample next eight distinct claimable images per role, subtract leases, sum 1/4^(d−1) divided by remaining work and halved for downstream approval. Strictly above 1.5× after dwell at boundaries. Simulate arrivals, slow review, opt-outs and dense objects. No new workflow events.

**Verify** R P · **Persistence** A · **High risk** yes · **Trace** A1 ASN-04 ASN-05 ADM-23.

#### 24 · Prospective focus windows

**Scope** — storage scoring history, domain policy.

Select by yield at future interval boundary, record actual winner and rule version. Reopen after restart with same winner. Verify unchanged historical awards at UTC boundaries and no recomputation on later edits.

**Verify** R P · **Persistence** D · **High risk** yes · **Trace** A1 ASN-05 STA-02..22.

#### 25 · Atomic configuration and schema copy

**Scope** — storage/repository/config, admin API.

One expected-revision transaction validates permissions, self and last-admin and commits all fields/members or none. Return authorized field diff. Serialize every writer, pin copy to source revision. Omit the corrections flag from editable configuration and preserve its persisted input for the export comparison in 48. Keep legacy imbalance readable and expose only 1–32 dwell, default 8.

**Verify** R P H · **Persistence** A · **High risk** yes · **Trace** D07 D17 A1 ADM-05..08 ADM-17 ADM-20.

#### 26 · Enrollment, presence and tutorial media

**Scope** — server config, auth/session, media and presence APIs.

Existing installations default to auto-enroll, invitation-only grants nothing. Presence exposes only active lease holders in viewer datasets. Member image route checks containment including symlinks. Preserve OAuth flow cookie/state, exact origin, CSRF and loopback-only development login.

**Verify** R H · **Persistence** B · **High risk** yes · **Trace** AUTH-07 AUTH-08 AUTH-21 ADM-18 F4.

#### 27 · Design system and action catalog

**Scope** — web tokens, components, strings, dev gallery.

Implement A3’s Touchline direction from the design pass specification in `design/design-system.md`. Include B’s class shape glyphs and live pixel size, and C’s per-image completion grid with entry into Inspect. Dark semantic tokens and shared palette, English catalog, shadcn-svelte/Bits UI/Tailwind, one dialog/menu, focus restoration, live regions, compact drawer, long-content states and action search. Verify desktop/tablet/phone and 200% zoom.

**Verify** W V · **Persistence** A · **High risk** no · **Trace** F1 F2 UX-01..45.

#### 28 · Shell, routes and identity

**Scope** — web routes, session and shell.

Login/about/datasets/deep work/admin routes obey role gates. Query-state Settings and Stats preserve workspace on Back. Advertised local login only. Shared stream with tab failover, poll on disconnect, revalidate on gap. Logout/account switch purges scoped query cache and preserves owner drafts. Build mismatch waits for save barrier.

**Verify** W L V · **Persistence** A · **High risk** yes · **Trace** F4 F5 F7 F10 AUTH-01..39 UX-01..45.

#### 29 · Draft storage and browser command coordinator

**Scope** — web IndexedDB, navigation and mutation coordinator.

Single coordinator handles stale claims, exact lease/sequence validation, targeted release, explicit takeover, pending navigation and late acknowledgments. Conditional GC and undecodable sweep in write transaction. Failed initial read offers retry or explicit local protection opt-out. Device/server save indicators and unload barrier reflect actual commits.

**Verify** W L · **Persistence** C · **High risk** yes · **Trace** F5 F6 F8 D11 D12 CST-01..25.

#### 30 · SVG viewport and box tool

**Scope** — web editor registry, SVG viewport, shared geometry fixtures.

One original-pixel transform, CSS-pixel hit tolerance, pointer capture/cancel, DOM handles and accessible list. Run shared golden vectors through reducer and renderer. Keyboard create/move/resize, grouped undo, bounded original detail preserving zoom. Measure dense input latency, dropped frames, hits and heap over repeated claims.

**Verify** W L V · **Persistence** A · **High risk** no · **Trace** F2 F9 CNV-01..36.

#### 31 · Pose tool and comparison renderers

**Scope** — web tools/skeleton, readonly overlays.

Any slot including optional first supports any order, Occluded, Not present or unanswered. Nearest eligible hit wins. Named point selection works without pointer. Standalone poses and pinned templates render correctly. Compare original/proposed per kind and describe change list.

**Verify** W L V · **Persistence** D · **High risk** yes · **Trace** F9 D09 D10 SKL-16 SKL-19 REV-11.

#### 32 · Annotation workspace

**Scope** — web annotate, queue and prediction hints.

Objects/Overview, bounded prefetch, shared Previous/forward and silent advance preserve displayed identity. Show suppressed/retainer and Confirm no objects. Undoable prediction reset preserves evidence. Correct skeleton delete text. Independent feedback failure. Switch offer/Stay and exhaustion preference preserve drafts, name next workflow.

**Verify** W L V · **Persistence** C · **High risk** yes · **Trace** F8 A1 D16 ASN-01..36 CNV-29..30 PRE-01..25.

#### 33 · Review workspace

**Scope** — web review and feedback components.

Compare by keyboard, display return context to reviewer and author, correct Objects copy, show actual blockers. Test approval, a fresh correction round and the self-review exception. Recover a current draft only when its lease and fingerprint match. Claim converted work through Objects or Overview and verify the effective outcome stays in force until a current decision supersedes it.

**Verify** W L V · **Persistence** C · **High risk** yes · **Trace** F8 D15 D16 REV-01..26.

#### 34 · Conversion panel and migration workspace

**Scope** — web admin conversion, migration workspace.

One Start conversion panel previews frozen eligibility/conflicts. Save object, Skip for now, Exclude object with reason and Submit image remain distinct when revisiting converted guides through current items. Check completed and excluded guides retain their dispositions and only outstanding work enters the queue. Render canonical counts, independent box review, source revisions and conflict on human edits.

**Verify** W L V · **Persistence** D · **High risk** yes · **Trace** U1 F8 F9 MIG-01..33.

#### 35 · Inspect grid, table and return

**Scope** — web inspect route/virtual window.

Bound loaded tiles, restore scroll and filters on Back. Deep-linked out-of-filter image, absent and forbidden have safe presentations. Role-gated columns, timeline, accessible overlays. Refresh preserves return reason outside URL, reconfirm stale with fresh operation, retry unknown with original ID. Enforce 100-workflow cap.

**Verify** W L V · **Persistence** A · **High risk** yes · **Trace** F8 D13 INS-01..24.

#### 36 · Statistics and completeness

**Scope** — web statistics overlay and header.

Show image headline, remaining histogram, last blockers by role, excluded/repair, updating/sample time and secondary eligible-pair percentage. Explain changed denominator. Show exact ties beyond third place, accessible daily table, scope streak across accessible datasets, distinguish all four units. No browser scoring.

**Verify** W L V · **Persistence** A · **High risk** no · **Trace** A1 D18 D19 STA-01..25 AUTH-24..25.

#### 37 · New dataset and import panels

**Scope** — web datasets/new, imports, upload worker.

Empty, pinned copy or folder source uses one Create dataset action at creation entry. Import panel has one Import dataset action, suggested editable fields, background incremental hashing, bounded batches. Zero-progress nonempty chunk fails visibly. Row diagnostics discard stale dry runs. Owner job URL supports reselection, protected commit and acknowledged cancel.

**Verify** W L V · **Persistence** B · **High risk** yes · **Trace** U1 D04 IMP-01..36 AUTH-13 ADM-04..06.

#### 38 · Export and snapshot panels

**Scope** — web admin/exports and snapshots.

One Export action with auto mappings, split conflict rows, omissions and readiness by selection. List attributed jobs and expiry, distinguish requested download. Annotation and audit copy lists inclusions/omissions, member and full downloads. Reload and cancel specific job via durable URL or panel.

**Verify** W L V X · **Persistence** B · **High risk** yes · **Trace** U1 EXP-01..25 ADM-31..32.

#### 39 · Predictions and Activity

**Scope** — web automation and header activity.

One Generate predictions action for bound box/pose workflows. Inline reuse, paused scopes/run time and reason. Activity survives navigation, shows permitted job kinds and deep-links to panel. Reconnect reconstructs counts even when notices lost.

**Verify** W L V · **Persistence** B · **High risk** yes · **Trace** U1 F7 PRE-11..14 UX-01..45.

#### 40 · Administration, settings and tutorial

**Scope** — web admin sections, settings and tutorial overlay.

Restore every staged field including membership/workflowQueue only on acceptance and reauthorization. Show diff, reapply/discard; source-changed copy requests new preview. Explain upload/People locks. Edit template mapping/order and dwell, global bindings; tutorial image missing individually. Images section links to Inspect. Surface 47’s class-color validation in the schema editor and test a rejected color followed by a compliant save.

**Verify** W L V · **Persistence** D · **High risk** yes · **Trace** D08 D16 A1 ADM-01..44 AUTH-29.

#### 41 · Integrated parity and security journeys

**Scope** — real Axum fixtures and Playwright suites, parity ledger.

Close every ledger row against real operations or verified removal. Two roles/tabs, stale or lost response, next-claim failure, revoke while streaming, build switch, job restart, conversion/pose round-trip and admin CAS survive combined load. On a migrated copy, complete converted items through the current routes. Compare initial outcomes, scores and eligible exports with the pre-cutover replay from 48. Apply the A6 one-round limit only to retired-client witnesses. Replay storage evidence and port every retained inspector preset/input journey.

**Verify** R H P X L V · **Persistence** D · **High risk** yes · **Trace** T1 F1 A1 A2 D01–D19 API-001..109.

#### 42 · Capacity and latency qualification

**Scope** — benchmark fixtures, scripts and evidence.

On target hardware run cold/warm 100k images × 10 workflows under concurrent claims. Measure first tile, deep filtered p95, cursor churn, claim latency, index rebuild lag, peak RSS, retained client window and dense gesture timing. Compare to signed P0 budgets and record repeatable inputs.

**Verify** R L K · **Persistence** A · **High risk** yes · **Trace** A1 A2 INS-01..24 CNV-01..36.

#### 43 · Accessibility and physical input qualification

**Scope** — browser test suite, synthetic fixtures and device evidence.

Keyboard-only annotate, review, migration and all panels including error/recovery; verify names, roles, states, object list, focus, contrast, targets and reflow against WCAG 2.2 AA and product matrix. Run the keyboard journeys with NVDA and Firefox. On physical hardware exercise iPadOS Safari with Apple Pencil for edits, held pen + pinch, mixed input, capture loss and 200% zoom, plus desktop mouse/trackpad.

**Verify** L V · **Persistence** A · **High risk** yes · **Trace** T1 CNV-22..23 UX-01..45.

#### 44 · Release transaction and rehearsal tooling

**Scope** — tools/labello-deploy, deployment/, packaging workflows.

Stage same-identity server and hashed Svelte assets, history fallback, API errors and unbuffered SSE. Journal first access before upgrade, gate admission on replay and identity. Inject interruption before/after barriers. Rehearse complete restore including previous config and hidden private state.

**Verify** R P H L · **Persistence** D · **High risk** yes · **Trace** C1 F4 F5 F7 F10 A2 AUTH-32..39.

#### 45 · Retire old production entry points

**Scope** — Cargo workspace, apps/egui-mcp-inspector, apps/labello-wasm, crates/labello-ui and labello-client, API/domain/storage, CI.

Delete egui, WASM, inspector, demos, presets, retired ingress and unused routes per ledger including offline domain/storage, browser inference/model delivery, legacy helpers, dataset bindings and queue override. Remove legacy whole-image review passes and revision staging, migration navigation, the missing-object evidence UI, egui routes/DTOs and dataset keybinding routes. Verify the running product uses migrated provenance and export records without browser-prelabel trust-field readers or allowReviewerCorrections branches. Keep the one-way migrator and its source readers, including v2→v3, in the release until every production dataset passes 48 under maintenance. Only then retire migration-only readers no longer needed for replay or recovery. Preserve ignored files, global bindings, readiness and operator routes. Production tree and CI have no Trunk/egui dependency, run every replacement gate on final SHA.

**Verify** R H P L · **Persistence** D · **High risk** yes · **Trace** C1 F5 F11 D14 D17 API-001..109 ASN-33 PRE-24 ADM-33..34 CNV-28.

#### 46 · Operator handoff and release documentation

**Scope** — docs/, README.md, AGENTS.md, release checklist.

Reconcile normative pages to final tree, cross-check each disposition, publish operator instructions with verified backup/restore evidence, admit/abort authority and draft notice. Rehearse the exact candidate and previous release on production copy. Record go/no-go against all gates; operations perform one authorized transaction.

**Verify** G P L · **Persistence** D · **High risk** yes · **Trace** C1 F5 F10 A2 AUTH-32..39.

#### 47 · Class-color validation and cutover migration

**Scope** — domain class validation, storage configuration writes and v4 upgrade journal.

Implement A3’s compliance predicate and nearest-compliant-color mapping from `design/design-system.md`. Enforce the predicate on new class-color writes. Read legacy dataset TOML before applying the stricter validator. During cutover, use the configuration writer from 25 and the resumable upgrade from 17 to replace each violating color. Record the class ID, original color and replacement in the migration record. Preserve class identities, compliant colors, unrelated configuration and annotation history.

Test the specification’s boundary cases and deterministic nearest-color choices. Exercise historical v2 and v3 fixtures, an already compliant dataset, and interruption before and after configuration publication. A retry must produce the same TOML values and one recorded change per replacement. Complete the color journal before 48. Test both corrections-flag values across color replacement so the original export policy remains available for folding. Document config compatibility, journal recovery and full-root rollback in the persistence and configuration guides.

**Verify** R P · **Persistence** D · **High risk** yes · **Trace** A3.

#### 48 · Legacy-kind cutover migration

**Scope** — domain replay, storage upgrade journal, current work-item records and operator verification.

Capture the old release’s replay results on a stopped production copy before changing its format. Run 17 (v2→v3 where needed, then v4) and 47 first. In the same maintenance transaction, convert outstanding review passes, revisions and migration passes to current work items. Map each unfinished target once, preserve completed dispositions and keep prior decisions effective until current work supersedes them. Fold missing-object outcomes and browser-reported provenance into current records. Fold the historical export decision for reviewer corrections, including the omission reason, before removing the flag. Preserve original event bytes, IDs, digests and attribution.

Use the durable journal pattern from v2→v3. Pin source identities, stage records, verify replay and checkpoint publication per dataset. Interrupt at every publication boundary, resume a mixed root and rerun a completed root. Each must converge to the uninterrupted result with one mapping per target and no duplicate work, events or credit. Block admission on ambiguous mappings.

On copies of every production dataset, compare old and migrated replay by image, workflow, object/version and contributor. Require identical annotations, effective review outcomes, exclusions and reasons, provenance, scores and export eligibility including omission reasons. Compare selected export members under both historical flag values on fixtures. Rebuild from durable records with cold caches, verify outstanding items are claimable by the correct role, and retain privacy-safe counts and mismatch results. Repeat per-dataset verification on production before admission.

**Verify** R P X · **Persistence** D · **High risk** yes · **Trace** A6 D17 REV-20/24 MIG-15 ADM-17 PRE-23 CNV-27/28 REV-25.

## Dependency graph and parallel schedule

The graph uses the package IDs above. Each arrow is a prerequisite for acceptance. A3 and the design pass specification are external inputs, and final production admission is an operator decision.

```mermaid
flowchart TD
  design["A3 Touchline and design/design-system.md"] --> p27
  p47["47 Class-color validation and cutover migration"]
  design & p17 & p25 --> p47
  p48["48 Legacy-kind cutover migration"]
  p10 & p14 & p18 & p19 & p21 & p47 --> p48
  p01["01 Parity ledger and fixtures"]
  p02["02 Defect witnesses"]
  p01 --> p02
  p03["03 Contract generator and router ownership"]
  p01 --> p03
  p04["04 Live work-item slice"]
  p02 & p03 --> p04
  p05["05 Svelte scaffold and scenario harness"]
  p03 & p04 --> p05
  p06["06 Export split and snapshot event cut"]
  p02 --> p06
  p07["07 Browser source readmission"]
  p02 --> p07
  p08["08 Work acquisition and tab leases"]
  p05 --> p08
  p09["09 Command coordinator on server"]
  p08 --> p09
  p10["10 Review and visit projections"]
  p09 --> p10
  p11["11 Commit notifications and session SSE"]
  p05 --> p11
  p12["12 Durable job resource and ingest"]
  p11 --> p12
  p13["13 Import draft and commit adapter"]
  p07 & p12 --> p13
  p14["14 Export and snapshot delivery adapters"]
  p06 & p12 --> p14
  p15["15 Kind and conversion descriptors"]
  p05 --> p15
  p16["16 Template pins and pose draft codecs"]
  p15 --> p16
  p17["17 Resumable v4 upgrade"]
  p16 --> p17
  p18["18 In-place conversion jobs"]
  p09 & p12 & p17 --> p18
  p19["19 Server prediction adapters"]
  p12 & p16 --> p19
  p20["20 Ordered inspection and timeline"]
  p11 --> p20
  p21["21 Statistics and streak reads"]
  p11 --> p21
  p22["22 Incremental completeness"]
  p11 & p15 --> p22
  p23["23 Claim order and yield suggestions"]
  p08 & p22 --> p23
  p24["24 Prospective focus windows"]
  p21 & p23 --> p24
  p25["25 Atomic configuration and schema copy"]
  p05 --> p25
  p26["26 Enrollment, presence and tutorial media"]
  p11 & p25 --> p26
  p27["27 Design system and action catalog"]
  p05 --> p27
  p28["28 Shell, routes and identity"]
  p27 --> p28
  p29["29 Draft storage and browser command coordinator"]
  p05 & p08 --> p29
  p30["30 SVG viewport and box tool"]
  p15 & p27 --> p30
  p31["31 Pose tool and comparison renderers"]
  p16 & p30 --> p31
  p32["32 Annotation workspace"]
  p09 & p23 & p28 & p29 & p31 --> p32
  p33["33 Review workspace"]
  p10 & p28 & p29 & p31 --> p33
  p34["34 Conversion panel and migration workspace"]
  p18 & p28 & p29 & p31 --> p34
  p35["35 Inspect grid, table and return"]
  p20 & p28 & p30 --> p35
  p36["36 Statistics and completeness"]
  p21 & p22 & p28 --> p36
  p37["37 New dataset and import panels"]
  p13 & p25 & p28 --> p37
  p38["38 Export and snapshot panels"]
  p14 & p28 --> p38
  p39["39 Predictions and Activity"]
  p19 & p28 --> p39
  p40["40 Administration, settings and tutorial"]
  p25 & p26 & p28 & p29 & p31 & p47 --> p40
  p41["41 Integrated parity and security journeys"]
  p24 & p26 & p32 & p33 & p34 & p35 & p36 & p37 & p38 & p39 & p40 & p48 --> p41
  p42["42 Capacity and latency qualification"]
  p20 & p22 & p23 & p30 & p32 & p35 & p36 --> p42
  p43["43 Accessibility and physical input qualification"]
  p41 --> p43
  p44["44 Release transaction and rehearsal tooling"]
  p28 & p48 --> p44
  p45["45 Retire old production entry points"]
  p41 & p42 & p43 & p44 --> p45
  p46["46 Operator handoff and release documentation"]
  p45 --> p46
  p46 --> window["Maintenance window"]
```

Start 01, then 02 and 03 together. Run 06 and 07 on separate v3 branches while 04/05 establish the contract. After 05, start 08, 11, 15, 25 and 27 in separate worktrees. After their respective prerequisites, release the 2b job adapters and 2c query modules to independent writers. Start shell and viewport in parallel after tokens are available. Start 29 against the lease slice. Workspace, Inspect, Stats and panel PRs own distinct feature directories. Use the table's dependencies to release individual PRs without waiting for a whole wave. Run 42 as soon as its browser and query inputs land, 47 once 17, 25 and the design specification are ready, 48 once its current work, export, prediction, score and color packages land, 44 after 48 and the shell, and 43 on the integrated journey build. Reserve the physical iPad before P3.

With equal-sized PRs and available owners, one longest chain is **01 → 02 → 04 → 05 → 15 → 16 → 17 → 18 → 34 → 41 → 43 → 45 → 46 → window**. Equally long branches through 17 → 47 → 40, 17 → 47 → 48 and 17 → 18 → 48 rejoin at 41. These chains count dependencies assuming the design specification is ready when needed. Delay in hardware booking, directory access for the restore drill or owner approval can move the operational critical path.

| Shared file or interface | Single writer across tracks |
|---|---|
| Production router mounting, generated contract and root Cargo.lock | 03 contract maintainer. Feature PRs provide documented subrouters and fixture deltas. Serialize mount/regeneration edits through that maintainer on the feature branch before live checks. Plan dependency removal in 45 with the same lockfile owner. |
| Persisted domain schemas and migration journal | 16/17 schema maintainer. 48 extends the journal after 47. 18 proposes provenance fixtures and schema deltas to this owner. Agree frozen manifest and event shape before 17 signs off. 24 consults this owner for historical focus encoding. |
| Repository publication hook | 11 maintainer. Other tracks supply typed consumers. Keep durable write, dirty marking and post-commit delivery order explicit under cancellation. |
| Admin config writer and lock order | 25 maintainer. Agree config-before-image and root publication lock order with 08 and 13 at P1. |
| Frontend package.json/lockfile and scripts | 05 frontend maintainer. Predeclare dependencies and test scripts for 27 onward. Serialize additions and avoid each track regenerating the lockfile. |

Shared-file stewardship coordinates sequential changes; each package still has one implementing agent and one PR. When two prerequisites have separate unmerged heads, use fixture contracts or wait for their authorized common landing base. Do not hide another track's diff in a feature PR.

Follow [parallel development](../../../parallel-development.md). Before allocating, inspect `git worktree list --porcelain`. Record one clean common base SHA, one writer per `.worktrees/<group>-<track>/`, isolated data, ports, profiles and evidence. Reuse the track worktree for sequential branches. Base each focused PR on main or its declared predecessor's recorded head. Record dependency and base/head SHAs. Independent review uses another pinned checkout.

For each group, create a fresh local integration branch in `.worktrees/<group>-integration/`. Merge clean track tips in dependency order, record the combined SHA, run `./scripts/verify.sh changed <common-base-sha>` and all applicable manual and cross-track journeys. Put substantive resolutions on owning branches. Propagate changes through descendants, retarget after prerequisites merge and rebuild the combined branch after any head moves. Hand the user exact revisions, evidence, reproducible startup and remaining limitations. Group testing supplements per-PR Testing and independent acceptance. A local integration merge grants no authority to publish or merge to main.

## Cutover runbook

1. Before booking the window, build the final 45/46 release with one tag/source SHA, verify archive inventory, release images, immutable compressed assets and configuration. Rehearse on an access-controlled copy of the complete production root. Exercise the existing v2→v3 path if needed, then interrupted and uninterrupted v3→v4. Compare replay at every event boundary, hashes, image IDs, imported annotations, template mappings, job and scoring history. Report ambiguous layouts as read-only. Time upgrade, checks and full restore. Run the previous release on restored data and reproduce the baseline. Keep evidence aggregate.
2. Name the operator and go/no-go owner, confirm disk capacity and backup destination. Notify users to submit or discard egui drafts before the deadline. Check running imports, exports, conversions and assignments for protected commits or recoverable checkpoints. Stop if space, identity, replay or restoration evidence falls short.
3. Use the journaled transaction in [deployment](../../../deployment.md). Take the host lock, enable maintenance 503, gracefully stop and confirm the single server exited. Inventory and copy the stopped **full root**, including images, dot-directories, empty directories, auth, private jobs and lease controls. Verify source and backup against pre-copy hashes, entry types and modes, sync the backup. Record previous release/config generations and backup identity. Use the old release on an isolated copy of this backup to capture the per-dataset replay baseline for 48.
4. Publish candidate release/config without replacement. Flush `candidate_data_access_started` **before** any candidate opens the root. Run the rehearsed resumable upgrade under the single-writer guard. Check 47’s replacements against the rehearsed color mapping, then run 48 and compare every dataset against the stopped-root baseline. Any missing dataset or mismatch blocks admission. Verify journals, references, replay and per-dataset result before activating the new writer. Start candidate behind maintenance. Verify readiness reports exact tag/SHA and schema, asset inventory matches, protected representative reads work, and Caddy candidate routes distinguish history, missing assets and API failures. Verify unbuffered session SSE and coordinated reload using the candidate config on an isolated path. Use disposable data for mutations.
5. Confirm the operator's admission decision. Flush `admission_started`, switch Caddy to live and reload. Check login, representative deep link, image, scoped progress and Activity, static caching and SSE flush through production origin. Record terminal transaction status. Old UI, tools and retired routes are absent from this single release. Monitor safe error categories, queue and job lag, capacity and repair counts.
6. Before candidate access, failure leaves data untouched and previous generations selected under maintenance. After candidate access but before admission, stop candidate, reverify and restore the **entire** backup, select the previous executable **and** configuration, restart and verify. At or after admission, return to maintenance and enter manual recovery. Preserve journal, failed release, backup and newer writes, assess and obtain authorization for loss/reconciliation since backup. Restore the verified full root with the previous release/config only under that recovery decision. Never serve migrated data with the old binary. Follow boot recovery and first-install exceptions in deployment.md. An annotation snapshot cannot restore the installation.

## Documentation updates

Feature owners update the relevant current guide with the change when the behavior is supported. For staged implementations, label candidate-only instructions as such until admission. Package 46 checks the combined docs and removes historical setup guidance from current entry points. Preserve archive records.

| Packages | Current documents and changes |
|---|---|
| 03–05, 08–14, 19–26 | docs/api.md, architecture.md and operations.md under docs/. Method, grants, CSRF, safe errors, binary/redirect/SSE, job visibility and recovery, generated clients and projections. |
| 06–10, 15–18, 22–25, 48 | docs/persistence.md, docs/event-history.md, docs/workflow-policy.md and docs/migration.md. Authority, historical reads, per-image snapshot cut, private receipt retention, resume, template pins and frozen guides. |
| 07, 13–14, 16–19, 34, 37–39 | docs/import.md, docs/export.md, docs/prelabels.md. Strict/conditional import options, profile preservation/loss, revision mapping, snapshot scope, conversion and prediction evidence. |
| 21–26, 32, 36, 40 | docs/assignment.md, docs/scoring.md, docs/configuration.md and docs/administration.md. Role-separated queues, completeness units, prospective focus rule, enrollment, global bindings, dwell, membership CAS and tutorial media. |
| 27–40, 43 | docs/annotation.md, docs/stylus-input.md, docs/ui-ownership.md and docs/ui-design-guidelines.md. Routes, save status, single panels, gesture contracts, accessibility and verified physical devices. |
| 41–46 | docs/verification.md, docs/deployment.md, docs/operations.md, docs/getting-started.md, README.md including Current limitations, AGENTS.md, docs/limitations.md and docs/README.md/wiki index. Replace inspector/Trunk steps with release browser tests, describe v4 admission/restore and remaining unsupported workflows. |

## Risks

| Failure | Mitigation and release evidence |
|---|---|
| Contract mocks and route registrations diverge | Generate from actual production registration, require one current caller/disposition per operation and cross-decode actual replies in TS. |
| Retry writes history twice or a late tab releases another lease | Fence token generation, reconcile durable intent with actual event identity, inject failure on both sides of append. |
| A role change leaks job progress or presence | Reauthorize delivery and refetch, purge caches on identity change, test revocation with an already-open stream. |
| A template edit reinterprets old poses or export silently reorders slots | Pin immutable revisions and validate explicit mappings. Block incompatible pose exports with row diagnostics. Compare historical digest and mixed-prefix fixtures. |
| Hot updates invalidate cursors faster than a worker can browse | Measure deep traversal under active claims. Bound cached generations/TTL only if needed within the agreed memory ceiling. |
| Scheduling headline or reward changes after rebuild | Compare incremental counts to full export evidence after each generated operation. Persist actual historical winners. Include cold rebuild racing a lease expiry and hot claim. |
| Browser automation misses Pencil or assistive-tech failures | Gate on a named device/OS/browser and reader pairing, save observed task results with candidate SHA. |
| Cutover overruns or rollback destroys admitted work | Time restore on production copy, budget space/time, journal admission, fence traffic, explicitly account for post-backup writes before manual restore. |

## Decisions and remaining questions

1. A3 selects Touchline with the borrowings listed in 27. The design pass supplies `design/design-system.md` before 27 and 47 start.
2. Which deployment hardware and measured latency/RSS ceilings define go/no-go? Recommend measuring the current release and candidate with identical workload, documenting cold and warm ceilings, and reserving headroom for jobs before accepting 42.
3. A4 names NVDA with Firefox and iPadOS Safari with Apple Pencil for 43. Record exact versions and operator availability at P0.
4. A4 allows a window at any time, including longer than a day, because Labello is essentially unused. Rehearse backup, upgrade, verification and full restore, and name the person authorized to admit traffic or approve post-admission data loss.
5. What reconnect interval must private retry controls cover? Recommend setting it from operational disconnect and session/lease limits before 09. Keep submission receipts with history and preserve the per-kind artifact quotas.
