# Parity ledger

[The ledger](parity.tsv) has 455 capability cases and 109 HTTP cases. The join key is the ID from the [inventory](../inventory/00-index.md). The HTTP cases include the browser's export download HEAD. Access and current caller are separate columns so that a deployment or repair operation survives a search for unused browser routes.

## Baseline

| Item | Identity or qualification target |
| --- | --- |
| First package checkout | `c30383588a3fed33c2916c1f164f44ebef9e5873` |
| Inventory and integration base | `0ce87b731dbcf162cd9f4c981a9ce5fd025f9b4b` |
| Old bundled client and server | `releaseTag=v1.2.5`, `sourceCommit=ed056588d1b907d6aa6b62519449acc8128155e6` |
| Desktop browsers | Chromium, Firefox, Safari |
| Assistive technology | NVDA with Firefox |
| Physical input | iPadOS Safari with Apple Pencil, including mixed finger and pen input |

The identities pin the release and the docs-only planning commits above it. Qualification uses the viewport, DPR, 200% zoom, larger-text and keyboard cases in the [UI verification matrix](../../../../ui-design-guidelines.md#verification). The [desktop keyboard and pointer results](accessibility.md) record the tested engine versions and the remaining physical-device and assistive-technology checks.

## Updating a case

Use UTF-8 with one tab between fields. The baseline observation, role abbreviations and source locations refer to the corresponding inventory report at the pinned base. The current caller column names the feature, operator or service that exercises the capability. For HTTP it lists the UI entry and any transport method. The source column uses the evidence locations and path abbreviations from the corresponding inventory report. An unused facade method can still have an implementation.

A **keep** case exercises the baseline observation under its recorded role. **Change** retains the applicable parts of that observation and checks the new expectation. **Drop** verifies retirement at cutover, including any retained reader. **Defer** verifies that the feature stays outside the first release. Decision IDs refer to the [decision log](../decisions.md). Area decisions use their capability or defect ID where available. Later amendments take precedence.

Each successor case has a roadmap package number and stable case ID. The case names the expected behavior at its owning package. For example, 44/API-003 runs the readiness probe against a healthy and a damaged disposable root. Keep the role, fixture setup and assertion together when porting a case. Replace the case reference with its executable test location when the owning package lands.

Fixture names such as `prelabel-boxes`, `import-ready` and `review-correction` identify starting states from the retired client's inspector. The [crosswalk](presets.md) lists them. Set up the condition named in the baseline or expectation before performing the action. Axum fixture names refer to the test families listed in the [route inventory](../inventory/14-api-contract.md). Those families supply disposable repositories and authenticated operations for backend cases. Setup for export lives in the export handler's tests.

## Compatibility evidence

- [Versioned annotation batch](../../../../../crates/labello-api/src/tests/fixtures/annotation-batch-v3.json) exercises the existing mutation DTO's custom reader and writer.
- [Legacy events](../../../../../crates/labello-domain/tests/fixtures/events-v2.json) cover annotation edits, reviews, assignments, reviewer correction and adjudication. The [mixed JSONL log](../../../../../crates/labello-domain/tests/fixtures/mixed-events.jsonl) has a v2 creation followed by a v3 version. The [replay test](../../../../../crates/labello-domain/tests/parity_replay.rs) compares each event and every prefix's derived state.
- [Storage fixtures](../../../../../crates/labello-storage/tests/fixtures) cover dataset and account TOML, the image index and the manifest returned by snapshot creation. The [storage test](../../../../../crates/labello-storage/tests/parity_artifacts.rs) compares file sizes and BLAKE3 hashes through the snapshot writer, normalizing its generated ID and timestamp.
- API-003 retains the deployment probe. API-066 and API-067 retain explicit repair and cache rebuild. Their access column records the actual handler policy. Under A6, use the [historical evidence tests](../../../../../crates/labello-api/src/tests/missing_objects.rs) to pin the source replay for 48. Compare migrated rejection outcomes and browser-reported provenance before 45 retires the marker UI, legacy trust-field readers and retired operations.

Run `python3 docs/archive/plans/frontend-rewrite/ledger/check.py` after editing the ledger. It checks inventory coverage, HTTP method and path identity, required fields, duplicate IDs and known generic successor assertions. Only non-HTTP keep cases may use the pinned baseline as their entire assertion.

The W02-D01 through W02-D19 IDs in the successor-case column point to [defect witnesses](defects.md). Each entry gives the setup, observed or source-derived baseline result, and the assertion for the fix package.

## Integrated qualification

The final column of each row identifies the operation or implementation to exercise. For each of the 109 baseline HTTP rows, the first entry classifies the exact method and path in the current generated contract or the router's legacy-operation inventory. Further entries identify successor operations, tests or production owners. `mounted-legacy` includes the operator repair endpoints and readiness probe. Their callers and access policy still apply. `retired` marks a removed entry point. `check.py` verifies removed source files and the router test verifies removed HTTP operations. `pending-consumer` marks a retained operation, control or required assertion still awaiting integrated evidence. A valid operation ID alone proves registration. Check its role, input, failure behavior and outcome against the row.

WP45 removed the 36 dropped capabilities and the HTTP operations only the old client used. API-001/003/066/067 stay for infrastructure and repair. Live tests create historical data with a [frozen server build](../../../../../apps/labello-web/README.md#live-mode).

The [inspector crosswalk](presets.md) covers all 80 named starting states. It describes which journeys use Chromium scenarios, real Axum or storage replay. The one-fix-round limit in A6 applies only to witnesses of the retired client. It never limits checks on event replay, effective outcomes, source readers, scores or export eligibility.

Integration `ace613974a816f8eaf7b8fe57cd1042af1aad2c5` includes the independently accepted presence and workspace streak controls (PR 287). AUTH-21/22, UX-04 and API-002 map to grant-filtering, avatar and keyboard tests. AUTH-24/25, STA-23 and API-076 map to the live lease holder and server-sampled badge, unsupported scoring and UTC rollover. The header query uses the dataset key invalidated by a dataset change or resync. STA-17 still requires the comparison between workspace and ranking streaks.

Integration `e0d6f109faf5f488648c7b0be04dcdfc37d4bf5b` includes the accepted Inspect visibility controls (PR 291). INS-13/14 map to the geometry, status and workflow intersection, visible group labels, unsupported-kind legend and real same-colour classes. INS-16 maps to independently collapsible desktop panels, keyboard operation and returned focus in compact drawers, and image-preview failure and recovery.

### Accepted consumer evidence

At integration `5f5521ae4e2483070e1c1bacbce320d6084ce34e`, 25 of the 34 previously pending rows have evidence for their successor operation. The final column of [the ledger](parity.tsv) names the tracked owners and tests for each row. This reconciliation uses the accepted package checks.

| Rows | Observed outcome and accepted evidence |
| --- | --- |
| PRE-14, API-085 | ScopePanel shows the paused pair, run and UTC update time. The live scope journey resets a dataset after its last binding disappears, discloses whole-job cancellation, and resumes preparation. Scope changes and stale revisions clear consent. The API tests cover authorization. [#286](https://github.com/HULKs/labello/pull/286), [#294](https://github.com/HULKs/labello/pull/294) |
| IMP-04, API-087/091 | The root picker follows returned offsets into a granted directory. The staged-source picker applies the edited profile and retains the selected COCO representative. The Axum browse test checks grants and owner isolation after restart. [#286](https://github.com/HULKs/labello/pull/286), [#294](https://github.com/HULKs/labello/pull/294) |
| AUTH-17, ASN-05, STA-16, PRE-16 | The workflow description exposes the returned bonus, activates at its inclusive start and expires at its exclusive end. The storage tests retain the previous winner across rollout and restart and apply marginal yield at the boundary. Prediction confidence follows the displayed suggestion, including when its image loads late. [#297](https://github.com/HULKs/labello/pull/297) |
| AUTH-33, MIG-23 | The displayed companion uses the linked skeleton version. Switching the pending guide saves the previous box first. Redraw, deletion and submission preserve the targeted box identity. [#297](https://github.com/HULKs/labello/pull/297) |
| MIG-14/18/21, UX-28, API-058/060/061 | The live editor selects the second resolved guide, explicitly reopens it, reacquires it after reload and returns to unconfirmed Overview on resolution. A lost rapid-entry receipt preserves the intended second point. Replacing an independent companion requires consent to the displayed box and pose versions. The storage tests reject a different lease, actor, stale revision or companion version. [#290](https://github.com/HULKs/labello/pull/290), [#297](https://github.com/HULKs/labello/pull/297) |
| REV-04, CST-16, API-046 | Review renders the current workflow submitter and completes a correction. The mounted test distinguishes missing attribution from a failed lookup and retires late results. The annotation scenario fails the separate reasons read and checks that confirmation stays available. [#292](https://github.com/HULKs/labello/pull/292), [#299](https://github.com/HULKs/labello/pull/299) |
| REV-19 | Previous reopens the latest eligible visit from the exhausted pass, redisplays the effective approval and recovers a lost reply using the same operation. Router and history tests cover independence, restart, grant loss and forward navigation. [#296](https://github.com/HULKs/labello/pull/296), [#299](https://github.com/HULKs/labello/pull/299) |
| IMP-22, API-097 | The live imports reload, publish and read back ordered point states and envelope geometry. Paged examples show twelve duplicate occurrences across two pages, then restart at page one after a policy change. The router scopes examples to the owned job. [#292](https://github.com/HULKs/labello/pull/292), [#298](https://github.com/HULKs/labello/pull/298) |
| ADM-16 | Admin edits a pinned template and requires a confirmed mapping for a structural change. Existing poses reopen with their recorded slot order. [#295](https://github.com/HULKs/labello/pull/295), [#300](https://github.com/HULKs/labello/pull/300) |

### Remaining rows before release

| Rows | Remaining action |
| --- | --- |
| SKL-06/35 | Show that a pose with an **ambiguous** historical layout opens read-only. The accepted tests cover unambiguous pinned layouts. [#295](https://github.com/HULKs/labello/pull/295), [#300](https://github.com/HULKs/labello/pull/300) |
| MIG-12 | GuidePanel renders the frozen source version and an exclusion note for a displayed guide. Verify that selecting an already excluded guide **before** Revisit shows that guide’s saved note, revision and disposition and allows returning without a write. The accepted live revisit starts with two posed guides. [#297](https://github.com/HULKs/labello/pull/297) |
| IMP-18 | Blocking severity, bounded examples, refreshed findings and renewed consent are covered. Verify that a finding identifies its affected mapping row by stable ID and that editing that row refreshes its impact count. The demonstrated example starts in the job-wide findings list. [#298](https://github.com/HULKs/labello/pull/298) |
| IMP-20 | Edited class/workflow identities and collision checks are covered. The parser chooses the shared default colour by index and storage tests enforce the task limit. Verify the initial colours of multiple import rows in class order and the edited colour validation in that same mapping flow. [#298](https://github.com/HULKs/labello/pull/298) |
| IMP-34 | Reopening a completed import and following its accessible destination passed. Reopen an owned **failed** job at its durable URL and demonstrate the recovery action for its failure. The terminal failure branch currently offers New dataset. [#289](https://github.com/HULKs/labello/pull/289), [#292](https://github.com/HULKs/labello/pull/292) |
| STA-17 | Compare the workspace streak and across-accessible-datasets rankings streak for the same actor against the server UTC date and goals. The live header checks its own totals. The contributor comparison exercises chart values. [#287](https://github.com/HULKs/labello/pull/287), [#288](https://github.com/HULKs/labello/pull/288) |
| STA-21/22 | Contributor selection, shared periods, cumulative history, daily counts and the earliest activity year have integrated evidence. Complete keyboard traversal of chart values and spoken equivalents in Firefox with NVDA on Windows. [#288](https://github.com/HULKs/labello/pull/288), [#299](https://github.com/HULKs/labello/pull/299) |

WP42 still requires measurements against the ceilings on target hardware. WP43 retains the remaining integrated panel checks and physical Windows/NVDA, iPad/Pencil, zoom, mouse and trackpad runs. WP44 requires the stopped production copy, real guest, OAuth, TLS and release rehearsal gates. The 36 retired capabilities have absence checks. The current list is in the [release gates](../../../../deployment.md#release-gates).

### Generated cutover copy

The live fixture creates a v3 dataset with finished, exportable boxes and an outstanding legacy approval. After stopping the server it captures the original projection, upgrades the candidate, verifies a separate rehearsal copy, and admits the candidate with the captured baseline. This compares replay, scoring focus history and eligible exports before the browser changes the dataset. The outstanding approval completes through the current Overview. A staged server-directory import resumes after the same server restart.

The live suite captures this baseline with the frozen reader. Each production dataset needs a separate capture with the [deployed release](../../../../deployment.md#capture-replay-with-the-deployed-release).

On integration `126b5e6e70096f12a6d21aac94f56c253b9d30f8`, the extended `e2e/live/conversion.live.ts` journey poses one guide and excludes the other. The reviewer replaces the exclusion in Overview. The correction receipt requires a new object-review pass. After Objects and Overview approval, the reviewer exports the converted class and reimports the downloaded YOLO pose archive into a fresh dataset. The test compares both class labels, keypoint names, order, states and normalized coordinates (tolerance 1e-6) through Inspect. It distinguishes the two poses by the optional point that is visible on the replacement and absent on the original.

The fixture uses generated images and synthetic actors. Production dataset copies, their exact deployed-reader captures and per-copy comparisons remain operator gates. Physical input, assistive technology, target hardware, release routing and rollback have their own qualification packages. The generated run leaves the production gates open.

### Timing witnesses

| Observation | Evidence and scope |
| --- | --- |
| Settings fails to reopen by shortcut | Five of eight first attempts on the WP41 baseline lost the shortcut. During Bits UI exit animation the focused body received the key after the URL closed Settings, while a closed dialog still had `aria-modal=true`. The workspace registry now excludes closed dialogs from shortcut suppression. Eight consecutive first attempts passed after the change. |
| Edited destination ID includes a suggestion | Holding the real detection response until the empty destination ID had focus reproduced the overwrite. The ID owner now defers the suggestion until blur if the user leaves the value untouched. On integration `126b5e6e` with the fix, the journey focused the empty field at 1,886 ms, observed the name suggestion and empty ID at 1,949 ms, verified the typed ID at 1,955 ms, checked it at submission at 2,872 ms and reached its published route at 3,773 ms. |
| Checked import restores over a new edit | A delayed draft response on `fd608080` replaced a focused second destination with the previously checked ID. The panel now waits for draft restoration before exposing edits or submission. The live regression interrupts the first read, holds the successful retry, checks the restored attestation, then verifies that the commit uses the revision and hash for the newly edited destination. |
| Closed import retries a stale publication | On `203316f2`, closing during the stale commit, recovery read or later dry run produced three, two or one further calls respectively, ending in a second commit. The form now observes the session lifetime at each request boundary. Reopening creates a new form that reads the owned job. |
| Import ownership changes on the same URL | On `d92b6931` the first creator’s destination stayed visible after a second creator was confirmed, and a late receipt navigated the second creator. New dataset and the import detail now remount on creator change and withdraw on loss of create permission. Mounted browser tests hold a restore, recheck, stale or successful commit and a new source start across those transitions. |
| Terminal job update arrives before the import receipt | On `a10d89a2`, three live journeys stayed on the finished import screen. Holding the successful commit response until the terminal job was visible reproduced it in isolation. The form now records an already successful publication even after job cleanup stops further requests. The mounted panel opens its destination. A user who left stays on the newly opened page. |
| Browser-folder YOLO remains at startup | A review run at `f355be41` reported a timeout before the form appeared. Its failure artifact is unavailable. The exact reported nine-case file passed on its first run with the web client, Axum server and storage tools built from `f355be41f348c2a16cff94f9aac2f414d85fb0f2`. The YOLO case took 1.8 s. It also passed in twelve fresh contexts on the WP41 branch. The test attaches only request start and response timing/status if navigation fails. The original cause remains open. In a separate independent review on `5dd93bbd`, two startup assertions exceeded five seconds before publication. The probe passed with a 30-second allowance. The delay has no established product cause. |
| Catalog recovery fixture | In the full Chromium run, the outage fixture released catalog reads before clicking Try again. The error heading had appeared, but the failure snapshot then contained a populated catalog and no retry button. The fixture now keeps background reads failing until the click reaches the document. A separate failure snapshot still showed the claim in progress when the fixture expected an image error. It now waits for the actual failed preview request before asserting its error UI. Both recovery journeys passed in eight fresh contexts apiece. |
| Conversion handoff after reviewer correction | On `ace61397`, the test selected Overview before the prior Objects approval finished. The failure screenshot showed the idle Start reviewing screen. A second assertion expected Saved to server while the completed pose still showed Saving to server. The journey now checks the Objects receipt and that its displayed item closes before selecting Overview. The pose test waits for the receipt for the draft with every slot answered before asserting its save status. All three live conversion cases and the integrated header journey then passed. |
| Concurrent final approvals | The storage regression races final approvals, compares the number of winners and reads the resulting task. Its prior 300-run record is in [defect witnesses](defects.md). The WP41 baseline passed 64 independent first attempts. |
