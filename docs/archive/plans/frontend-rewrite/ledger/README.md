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

The identities pin the release and the docs-only planning commits above it. Qualification uses the viewport, DPR, 200% zoom, larger-text and keyboard cases in the [UI verification matrix](../../../../ui-design-guidelines.md#verification). Record OS, browser, assistive technology and device versions with the eventual run. Device availability and measured results are still pending.

## Updating a case

Use UTF-8 with one tab between fields. The baseline observation, role abbreviations and source locations refer to the corresponding inventory report at the pinned base. The current caller column names the feature, operator or service that exercises the capability. For HTTP it lists the UI entry and any transport method. The source column uses the evidence locations and path abbreviations from the corresponding inventory report. An unused facade method can still have an implementation.

A **keep** case exercises the baseline observation under its recorded role. **Change** retains the applicable parts of that observation and checks the new expectation. **Drop** verifies retirement at cutover, including any retained reader. **Defer** verifies that the feature stays outside the first release. Decision IDs refer to the [decision log](../decisions.md). Area decisions use their capability or defect ID where available. Later amendments take precedence.

Each successor case has a roadmap package number and stable case ID. These are specifications for future tests. For example, 44/API-003 runs the readiness probe against a healthy and a damaged disposable root. Keep the role, fixture setup and assertion together when porting a case. Replace the case reference with its executable test location when the owning package lands.

Fixture names such as `prelabel-boxes`, `import-ready` and `review-correction` identify starting states from the [inspector preset catalog](../../../../../apps/egui-mcp-inspector/README.md). Set up the condition named in the baseline or expectation before performing the action. Axum fixture names refer to the test families listed in the [route inventory](../inventory/14-api-contract.md). Those families supply disposable repositories and authenticated operations for backend cases. Setup for export lives in the export handler's tests.

## Compatibility evidence

- [Versioned annotation batch](../../../../../crates/labello-api/src/tests/fixtures/annotation-batch-v3.json) exercises the existing mutation DTO's custom reader and writer.
- [Legacy events](../../../../../crates/labello-domain/tests/fixtures/events-v2.json) cover annotation edits, reviews, assignments, reviewer correction and adjudication. The [mixed JSONL log](../../../../../crates/labello-domain/tests/fixtures/mixed-events.jsonl) has a v2 creation followed by a v3 version. The [replay test](../../../../../crates/labello-domain/tests/parity_replay.rs) compares each event and every prefix's derived state.
- [Storage fixtures](../../../../../crates/labello-storage/tests/fixtures) cover dataset and account TOML, the image index and the manifest returned by snapshot creation. The [storage test](../../../../../crates/labello-storage/tests/parity_artifacts.rs) compares file sizes and BLAKE3 hashes through the snapshot writer, normalizing its generated ID and timestamp.
- API-003 retains the deployment probe. API-066 and API-067 retain explicit repair and cache rebuild. Their access column records the actual handler policy. CNV-27 and REV-25 preserve historical missing-object evidence after CNV-28 and API-069 retire the writer. PRE-23 preserves historical browser execution evidence after PRE-24 retires browser inference. Keep the [historical evidence tests](../../../../../crates/labello-api/src/tests/missing_objects.rs) through cutover.

Run `python3 docs/archive/plans/frontend-rewrite/ledger/check.py` after editing the ledger. It checks inventory coverage, HTTP method and path identity, required fields, duplicate IDs and known generic successor assertions. Only non-HTTP keep cases may use the pinned baseline as their entire assertion.

The W02-D01 through W02-D19 IDs in the successor-case column point to [defect witnesses](defects.md). Each entry gives the setup, observed or source-derived baseline result, and the assertion for the fix package.
