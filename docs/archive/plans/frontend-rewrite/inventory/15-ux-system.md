# Frontend rewrite inventory · shared UX system

## 1. Summary

Labello has three dataset work destinations: Annotate, Review and Inspect. Dataset administration is a separate role-gated utility. Setup owns sign-in, dataset selection and creation. [Navigation dispatch](https://github.com/HULKs/labello/blob/5f5521ae4e2483070e1c1bacbce320d6084ce34e/crates/labello-ui/src/setup.rs#L761)

Statistics is an overlay with an independent dataset scope. A reviewer can check rankings and resume on the same object with the same unsent edits and zoom. [Statistics contract](https://github.com/HULKs/labello/blob/0ce87b731dbcf162cd9f4c981a9ce5fd025f9b4b/docs/ui-design-guidelines.md#screen-patterns)

The work shell gives the canvas the remaining space after the context bar, workflow selector, inspector and bottom decisions. The sides become blocking drawers before the canvas becomes unusable. [Layout contract](../../../../ui-design-guidelines.md#layout)

A change of view can release an assignment, discard edits or require a decision. Browser history and deep links will need the same transition owner as visible navigation. [Transition decisions](https://github.com/HULKs/labello/blob/5f5521ae4e2483070e1c1bacbce320d6084ce34e/crates/labello-ui/src/panels/overlays.rs#L111)

The design already specifies target sizes, contrast, keyboard behavior and browser zoom. Existing tests are valuable acceptance fixtures, especially where they test a decision across a resize or a late response. [Verification matrix](../../../../ui-design-guidelines.md#verification)

This is source inspection at `ed05658`. Evidence below identifies encoded behavior and past fixes. No browser, device, build or test was run for this inventory.

## 2. Screen and surface inventory

Paths in the tables are relative to `crates/labello-ui/src/` unless prefixed with a repository directory. Line numbers refer to the revision above. Roles are **public**, **signed in**, **creator** (session capability), **member** (any role in this dataset), **A** (annotator), **R** (reviewer) and **D** (data admin). Entries inherit the role of their host where indicated. Admin alone does not grant Annotate or Review. Role evidence: `setup.rs:103,761,860`, `app/selection.rs:202`. An exit to another work destination passes through the transition rules in `setup.rs:785,828`. Repeated controls and field-specific option lists are grouped with their owning panel.

| ID | Screen or surface and purpose | Entry → exit | Role | Evidence |
|---|---|---|---|---|
| UX-01 | Browser startup status, then graphics/session/draft discovery | Launch → eligible Setup or restored workspace. Update navigation temporarily replaces interaction | Public | `apps/labello-wasm/index.html:119`, `app/shell.rs:9,53` |
| UX-02 | Shell and dataset identity, streak, destination and utility actions | Every interactive view → destination, utility, Setup or sign out | Host | `panels/app_bar.rs:2,141,342,476` |
| UX-03 | Application navigation drawer with account identity, sign out and contextual tutorial | Header trigger when direct actions do not fit → select or dismiss, return focus on dismissal | Host | `panels/app_bar.rs:185,230,401` |
| UX-04 | Presence popover, avatars/initials and overflow, active users and datasets | Header presence → dismiss | Signed in when available | `presence.rs:181`, `docs/ui-design-guidelines.md:454` |
| UX-05 | Connection/status popover with textual status and application messages | Header dot → dismiss | Host | `presence.rs:214,266` |
| UX-06 | Setup shell and sign-in, available methods after discovery, GitHub or enabled local development login | Signed-out entry or sign out → session discovery → dataset choice. Advanced connection and About also available | Public | `setup.rs:23,103,231` |
| UX-07 | Advanced connection, endpoint selection | Setup section → apply or select another section | Public | `setup.rs:170,195` |
| UX-08 | About, web/server release and commit, copy/manual-copy disclosure, retry update | Setup section or persistent mismatch warning → previous task via guarded navigation or another section | Public | `build_information.rs:125,150,240,259,272` |
| UX-09 | Dataset chooser, recommended dataset, role badges and full catalog | Sign in/Home → authorized work destination, Stats or dataset administration | Signed in | `setup.rs:350,539,828,864,888` |
| UX-10 | Create dataset with optional schema-source selector and preview | Setup Create → create or choose another section | Creator | `setup.rs:103,580,619` |
| UX-11 | Import Source and Configure screens, profile, destination, transport and source registration | Setup Import → configure source → preflight. Recover by job ID disclosure can resume a job | Creator + import capability | `import_flow/views/shell.rs:2,73,107`, `import_flow/views/source.rs:2,158` |
| UX-12 | Import source picker | Configure source → choose source or cancel | UX-11 | `import_flow/orchestration.rs:323` |
| UX-13 | Import Preflight/Ready, diagnostics disclosure, mapping editor and commit decision | Source registered or resumed job → fix/validate mapping → commit | UX-11 | `import_flow/views/plan.rs:2,216`, `import_flow/views/shell.rs:44` |
| UX-14 | Import Running, Failure and Success screens | Commit/recover → monitor → inspect outcome, restart or open published dataset as offered | UX-11 | `import_flow/views/terminal.rs:2,31,72` |
| UX-15 | Annotate Objects and Overview workspace. Draw/edit boxes or skeletons, resolve prelabel objects, complete image | Dataset/Annotate → class/workflow/pass → claim and edit → submit, skip, previous or switch | A | `setup.rs:761,785`, `work_items.rs:153`, `workspace_canvas.rs:56`, `prelabel_review.rs:40,262` |
| UX-16 | Review Objects and Overview workspace, direct correction, approval and historical revision | Dataset/Review → workflow/pass and item → approve or submit correction, skip, previous or switch | R | `panels/workspace_actions.rs:6`, `review_revision.rs:20`, `review_corrections.rs:319,427` |
| UX-17 | Migration workspace inside Annotate/Review. Object skeleton, inspection/revisit, exclusion, full-image overview, missing-object creation/edit and review confirmation | Configured migration activity/eligible assignment → save and advance, keep disposition, confirm, revisit or switch | A or R per assignment | `manual_migration.rs:149,599,696,896,985,1078,1127,1251,1704` |
| UX-18 | Work context bar, identity/progress, type, review attribution, phase, panel and canvas controls | Work entry → toggle side, fit, pan or refocus as applicable | A/R | `panels/workspace.rs:191,211`, `panels/review_context_bar.rs:1` |
| UX-19 | Workflow selector panel or left modal drawer. Class → activity → workflow → Objects/Overview, blocked reasons, availability retry and boost | Work entry, left toggle or W → select pass, collapse or dismiss | A/R | `panels/task_selector.rs:77,97,105,177,210,234`, `panels/workspace.rs:117` |
| UX-20 | Work inspector panel or right modal drawer. Active objects, keypoint placement and visibility, historical missing-object evidence, review context and edit actions | Work entry, right toggle or I → select/edit, collapse or dismiss | A/R | `panels/inspector.rs:2,28,64,174,250,336`, `missing_objects.rs:58` |
| UX-21 | Review correction panel, exclusion menu, scoped reasons and staged changes | Review inspector → edit/remove/add/set exclusion → stage or submit, reset as applicable | R | `review_corrections.rs:82,107,427,552`, `panels/inspector.rs:307,336` |
| UX-22 | Bottom workflow actions and More popup. One current primary decision across annotation, review and migration | Work entry → direct command or More → same command. Dismiss menu to resume | A/R | `panels/workspace_actions.rs:6,71,92`, `panels/workspace_overflow.rs:196`, `manual_migration.rs:1354` |
| UX-23 | Task tutorial floating window, scrollable configured title and example text | Work help action or ? → window close or toggle; canvas retains size | A/R | `panels/overlays.rs:2`, `ui_tests/suites/responsive.rs:661` |
| UX-24 | Companion placement guide on canvas. Exact source skeleton version guides manual boxing, while selection retains box identity | Select pending derived companion → draw its box and advance | A | `companion_guides.rs:6,34,57,87` |
| UX-25 | Workflow-change notice and saved-reason overlay, including short-height full-feedback window and Additional info disclosure | Automatic fallback or matching image/workflow history → read, expand or dismiss | A/R | `panels/workspace.rs:25,61`, `workflow_reasons.rs:144`, `docs/ui-design-guidelines.md:294` |
| UX-26 | Assignment-transition dialog with current workflow, pending destination and consequences | Guarded switch, sign out, skip, history or dataset change → submit and switch, release/discard and switch, or cancel as offered | A/R | `panels/overlays.rs:111,156,185,351`, `panels/workspace.rs:96` |
| UX-27 | Draft recovery dialog for work or admin | Stored draft + validated context → recover/discard valid draft, keep/discard status for stale/conflicting draft | Draft owner | `panels/overlays.rs:43,63,88` |
| UX-28 | Reconcile migration companion dialog | Changed source in migration inspector → explicit reconciliation or cancel | Eligible migration user | `manual_migration.rs:1513,1565`, `panels/overlays.rs:233` |
| UX-29 | Discard migration draft dialog | Revisit or reload with unsaved input → discard and open/reload, or keep editing | Eligible migration user | `panels/overlays.rs:266`, `manual_migration.rs:2475,2509` |
| UX-30 | Inspect workspace and canvas context/navigation bar | Dataset or shell Inspect → choose image, inspect layers, fit/navigate, leave through guard | Member | `dataset_inspector.rs:448,577`, `dataset_inspector/panels.rs:11,95`, `setup.rs:785` |
| UX-31 | Images gallery, thumbnail navigator and workflow/class/status filter menus; left drawer when narrow | Inspect Images → select/filter → coherent replacement image; dismiss drawer | Member | `dataset_inspector/gallery.rs:46,530,567`, `dataset_inspector/panels.rs:270` |
| UX-32 | Overlays sidebar or right drawer with type/status visibility, per-workflow information popup and return-to-work reason form | Inspect Overlays → filter layers or choose return workflow and submit/discard reason | Member; return requires R/D | `dataset_inspector/panels.rs:251,270,382,443`, `dataset_inspector.rs:658,770,776` |
| UX-33 | Admin shell, common staged changes, save/discard and section navigation | Authorized dataset action or shield → section, save/discard before leaving with edits | D | `admin/shell.rs:2,219,262`, `setup.rs:785,860` |
| UX-34 | Overview, dataset details and validation summary | Admin Overview → edit, save or another section | D | `admin/overview.rs:2,86,108` |
| UX-35 | People, dataset users and role assignments | Admin People → stage permission changes, save/discard | D | `admin/people.rs:2,174` |
| UX-36 | Images, roots and ingestion, filterable image explorer, grid/cards | Admin Images → ingest/inspect status or browse results → another section | D | `admin/images.rs:2,91,365,398` |
| UX-37 | Schema, quick class workflows, classes, advanced labeling workflows, instructions, skeleton topology, review and balance | Admin Schema → edit fields/relationships → validate and save/discard | D | `admin/schema.rs:2,39,223,407,602,649,808,1014` |
| UX-38 | Confirm removal modal for destructive configuration edits | Remove named item → confirm staged removal or cancel | D | `admin/schema.rs:1402,1419` |
| UX-39 | Automation, prelabel model/editor checks and generation status, work queues and overlapping-box policy | Admin Automation → configure/check/run as available, save staged changes or leave | D | `admin/automation.rs:2,14,22,46`, `prelabel_flow.rs:111`, `admin/prelabel_models.rs:481` |
| UX-40 | Snapshots and expandable snapshot details | Admin Snapshots → create/list, expand/collapse or leave | D | `admin/backups.rs:2,112` |
| UX-41 | Export configuration and job view | Admin Export → select profile/content, request export, monitor job and obtain artifact | D | `export_flow/views.rs:2,227`, `admin/shell.rs:262` |
| UX-42 | Discard staged Admin changes dialog | Admin Discard → discard config/permission changes or keep editing | D | `panels/overlays.rs:317` |
| UX-43 | Statistics modal, dataset/all selector, leaderboard/history graph, metric/period/sort controls, activity day, totals, balance, task/class and throughput | Statistics from shell/Setup → choose authorized scope → Close/Escape returns to invoker and prior assignment | Signed in | `setup.rs:790`, `statistics.rs:50,158,510`, `docs/ui-design-guidelines.md:325` |
| UX-44 | Settings dialog, personal shortcut search, groups, conflict filter, key/mouse capture, reset, pan preference and legacy dataset preference selection | Settings utility or work shortcut → edit → save/cancel | Shell where offered; server-backed preferences require session | `panels/app_bar.rs:342`, `app/shortcuts.rs:16`, `panels/overlays.rs:369,460,586,724` |
| UX-45 | Discard shortcut changes dialog | Close dirty editor → discard or resume editing | Settings user | `panels/overlays.rs:829` |

```mermaid
flowchart TD
    Launch --> Setup
    Setup --> SignIn
    Setup --> About
    Setup --> Connection
    SignIn --> Catalog
    Catalog --> Create
    Catalog --> Import
    Import --> Source --> Configure --> Preflight --> Running
    Running --> Outcome --> Catalog
    Catalog --> Annotate
    Catalog --> Review
    Catalog --> Inspect
    Catalog --> Admin
    Annotate --> WorkShell
    Review --> WorkShell
    WorkShell --> Workflow
    Workflow --> Objects
    Workflow --> Overview
    WorkShell --> Inspector
    WorkShell --> Migration
    WorkShell --> Tutorial
    WorkShell --> Guard
    Guard --> Catalog
    Guard --> WorkShell
    Inspect --> Images
    Inspect --> Overlays
    Admin --> Sections["Overview / People / Images / Schema / Automation / Snapshots / Export"]
    Shell["Header or navigation drawer"] --> Setup
    Shell --> Statistics
    Shell --> Settings
    Statistics --> Return["Return to invoking context"]
    Settings --> Return
```

The map shows user transitions, not proposed URLs. Work shares one canvas shell. The central renderer still has a Stats branch, but signed-in navigation delegates to the overlay. The global overlay dispatcher checks draft recovery, companion reconciliation, statistics, revisit/reload, eligible assignment transitions, admin discard, settings and application navigation in that order before side drawers and tutorial. The import picker and schema removal confirmation belong to their sections. `panels/workspace.rs:2,75`, `setup.rs:785`, `import_flow/views/shell.rs:40`, `admin/schema.rs:1419`.

## 3. Design system inventory

| Family | Current values or behavior | Evidence |
|---|---|---|
| Surfaces | Dark only in the shared style. App #090e18, panel #0f172a, surface #152034, elevated #19243a, button #1d2b44, input #0c1320. Border #1e293b or strong #334155. Floating content may have elevation. | `theme.rs:9,184,301,359`, `docs/ui-design-guidelines.md:13` |
| Text and intent | Text #e2e8f0, muted #94a3b8, disabled #64748b. Accent #2dd4bf, hover #5eead4, pressed #14b8a6. Success #34d399, warning #fbbf24, danger #f87171, info/focus #60a5fa. Disabled and selected buttons retain separate interactive states and readable shortcut labels. | `theme.rs:9,184,374,410`, `theme/shortcut_tests.rs:1` |
| Canvas meaning | Annotation teal, selection amber, draft blue, suggestion violet #c084fc. Ordinary boxes retain annotation teal even when selected; stronger line/fill and white handle centers show selection. Skeletons use configured class colors. Halo, shape and dash differentiate lines, visibility, guide, draft and suggestion against variable image content. Absent points have no marker or incident edge. | `theme.rs:23`, `workspace_canvas.rs:439`, `docs/ui-design-guidelines.md:223` |
| Type | Inter Regular/SemiBold, platform fallback when browser fonts unavailable. Page 28, section 21, body 15, supporting 12, metric 30, monospace 13 logical points. Monospace for IDs, paths, geometry and numbers. | `theme.rs:45,131,148,158,184`, `assets/fonts/inter/`, `docs/ui-design-guidelines.md:35` |
| Geometry | Spacing 4/8/12/16/24/32. Control/inset/surface radii 8/10/12, pill radius saturated. Compact text field 28, nominal menu width 220. Standard action target 44. Focus and pointer target belong to whole button, including visually small dots. | `theme.rs:32,184`, `docs/ui-design-guidelines.md:141,465` |
| Components | Primary/secondary/quiet/danger buttons, selectable cards, badges/chips, metrics, associated single/multiline fields, inline messages, empty states, constrained dialogs. Desktop tables/grids become compact cards. Filters, dropdowns, disclosures, tooltips, sortable rankings and accessible charts carry context in their labels. | `theme.rs:321,370,478,519,576,637,659`, `admin/images.rs:365,398`, `dataset_inspector/gallery.rs:399`, `statistics.rs:482,510` |
| Icons and motion | Brand PNG/SVG and Inter assets. Code paints navigation, stacked image frames, Home, shield, chart, workflow types, side toggles and action icons. Selection dot/reason icon supplement the button semantics. Boost shimmer settles; disabled or reduced-motion state is static. | `assets/labello-icon.svg`, `theme.rs:107`, `panels/app_bar.rs:307,489`, `panels.rs:256`, `panels/workspace_actions.rs:275`, `docs/ui-design-guidelines.md:420,533` |

Product vocabulary is an English glossary with visible names, compact variants and shortcut aliases. Setup and import also contain literal English strings. No translation catalog, locale chooser or translation lookup surfaced in the audited UI and browser paths. Tutorial text comes from dataset configuration. Companion guides show annotation evidence, not onboarding instructions. `glossary.rs:1`, `glossary/shortcuts.rs:1`, `setup.rs:10`, `import_flow/views/shell.rs:12`, `panels/overlays.rs:6`, `companion_guides.rs:6`.

## 4. Responsive, keyboard, focus and accessibility contracts

Compact is below 600 logical points, Medium 600–1287, Wide 1288 and up. Short is under 480 high. Header collapse depends on measured content; crossing 600 alone does not decide it. At extreme zoom the streak moves inside the drawer, presence stays bounded and the dataset pill yields via truncation with its full name available. Wide work sides collapse independently; narrower modes show modal side drawers. Keep primary decisions visible once, bottom right. Overflow tries measured labels, icons and then More; a focused command moving into More transfers focus to its trigger without firing. `app.rs:101`, `docs/ui-design-guidelines.md:38,274`, `ui_tests/suites/accessibility.rs:474`, `ui_tests/suites/workspace_overflow.rs:89,103`.

Verify 320×568, 390×844, 600×800, 1288×820, 1440×1000 and short 320×320 at DPR 1 and 2; add 390×844 at DPR 3, 200% browser zoom, larger text and long names. Avoid page-level horizontal scroll outside intentional data regions. Test idle resize using requested frames only. Workflow columns are 64 wide, panel width 240–360, status/filter options 32 inside 44-point triggers. Saved-feedback details have a compact disclosure exception. `docs/ui-design-guidelines.md:85,141,166,294,360,450,505`, `ui_tests/suites/workspace_overflow.rs:356`.

Keyboard tab order follows task order. Keep material actions reachable including review, import, Admin saves, modal decisions and non-spatial annotation commands. Pointer placement is the stated spatial exception. Trap blocking dialogs, focus a meaningful control, restore invoker on dismissal, send Escape to the top dismissible surface. Supply full names, roles, state, focus indicator and textual equivalents including each chart value. Text contrast 4.5:1 (3:1 for large text); significant non-text boundaries/handles/focus indicators 3:1. Cached data, selected, expanded, disabled, busy and error states need semantic representation. Native AccessKit tests do not certify a browser/screen-reader combination. `docs/ui-design-guidelines.md:129,157,187`, `ui_tests/suites/accessibility.rs:312,370,536,605`.

### Default shortcut map

Personal preferences are global across datasets. Dispatch is workspace-scoped. Primary denotes the platform command modifier. Context and defaults come from `crates/labello-domain/src/keybindings.rs:97,244,273`; overrides by workflow/phase and focus guards are in `app/shortcuts.rs:95,187,274,402`.

| Context | Keys → commands |
|---|---|
| Work workspace | ? tutorial, W Workflow panel, I Inspector panel, Primary+, settings, Left previous image/history, X skip assignment |
| Loaded work image | Space primary completion/advance for current item, Delete delete, H toggle keypoint visibility, P pan mode, +/− zoom, 0 fit, R refocus |
| Annotation workspace / no image | [ and ] previous/next workflow; R retry when no image |
| Annotation image | Primary+Z undo, Primary+Shift+Z redo, Primary+S save, Up/Down previous/next object, Shift+Up/Down previous/next suggestion, A accept and D discard suggestion, N mark optional point absent, M add missing object where supported |
| Review | Y/N accept/reject action according to review state, Space uses current primary decision. Active correction editor handles Primary/Ctrl+Z. Review-specific dispatch can reinterpret navigation and visibility by phase. |
| Pointer and dismissal | Control-drag default pan modifier, configurable to Alt/Shift/Command; middle-drag pan. Escape exits pan or dismisses the active eligible dialog. Mouse bindings are supported for eligible buttons. |

Do not register all chords on the document unconditionally. Editing text, saving/loading, capture, popup menus, transitions and blocking overlays suppress workspace dispatch. A work drawer accepts its own toggle so the shortcut closes the drawer it opened. Repeated Space/Enter must not submit the next decision via a focused button. Legacy tool/offline actions are excluded from active dispatch. `app/shortcuts.rs:402`, `app/shell.rs:59`, `crates/labello-domain/src/keybindings.rs:97,614`, `ui_tests/suites/responsive.rs:1308`.

## 5. Feedback, confirmation and asynchronous states

| Situation | Current feedback and user action | Evidence |
|---|---|---|
| First entry or unavailable service | Startup status, session discovery before sign-in methods, reserved blank bar space, initial loading and region-specific failure/retry. About can show server unavailable independently of the web build. | `app/shell.rs:9,53`, `setup.rs:231`, `build_information.rs:240`, `panels/loading_bars.rs:1` |
| No data versus failed read | Dataset list, admin tables, gallery, presence and statistics have their own empty states or instructions. Failed stats must not imply zero activity. No selected inspector image prompts a selection. | `setup.rs:350`, `dataset_inspector/panels.rs:251`, `statistics.rs:158`, `docs/ui-design-guidelines.md:98,474` |
| Navigation/refresh | Keep previous coherent image, identity and inspector until replacement is ready, with retained controls disabled. Quiet background refresh; show stale data with retry on failure. Never dim previous image merely for release. | `docs/ui-design-guidelines.md:98`, `panels/inspector.rs:28`, `dataset_inspector.rs:1822,1893` |
| Saving and errors | Connection dot opens status/details, including notices/errors. Scoped messages for invalid fields, unsaved drafts, failed model checks and failed actions. Admin validation summary and save/discard status stay with the editor. Failed save preserves editable data. | `presence.rs:214,266`, `theme.rs:637`, `admin/overview.rs:108`, `admin/shell.rs:275`, `docs/ui-design-guidelines.md:118` |
| Jobs and transfer | Explicit actions expose progress. Import separates transport/preflight, running, terminal result and recover-by-ID. Unsafe recovered state offers restart. Export has job status, snapshots an expandable record, ingestion and prelabels local status. | `import_flow/views/shell.rs:73,107,131`, `import_flow/views/terminal.rs:2`, `export_flow/views.rs:227`, `admin/backups.rs:112`, `prelabel_flow.rs:111` |
| Cross-workflow and audit messages | Automatic fallback notice survives next load; no acknowledgment. Saved exclusion/rejection reasons scoped to image/workflow, newest first, with previous/replaced state, author, UTC and object details. Disable reason and boost appear on selector without extra tab stops. | `docs/ui-design-guidelines.md:294,412,420,533`, `panels/workspace.rs:25,61` |
| Confirmation/undo | UX-26–29, UX-38, UX-42 and UX-45 cover explicit loss/recovery decisions. An ordinary approval or correction is a workflow command; do not insert a generic confirmation in front of every submit. | `panels/overlays.rs:43,111,233,266,317,829`, `admin/schema.rs:1402`, `panels/inspector.rs:307` |
| Build mismatch and clipboard | Persistent lower-right warning opens About. Copy success requires platform confirmation; failed copy opens selectable manual text. Recovery waits for writes/operations, then reloads or offers retry. | `build_information.rs:125,150,272`, `docs/ui-design-guidelines.md:381` |

## 6. Tests that encode UX contracts

Test paths here are under `crates/labello-ui/src/ui_tests/suites/`. These are migration oracles by behavior, not a prescription to recreate the harness.

| Contract | Tests and what to reproduce |
|---|---|
| Small and short screens | `responsive.rs:2,48,105,338,608,661,688,748,874,927,1004,1050,1143,1201`: gating, import disclosure, one work action set, long identity, tutorial geometry, review decisions, admin header, scroll ownership, dialog fit and returned side width. |
| Overflow and idle resize | `workspace_overflow.rs:89,103,140,163,185,223,244,356,464,493`: every promotion boundary, long remapped chord, command uniqueness, focus transfer, stable canvas after resize, stop repainting and migration/review phase coverage. |
| Accessible names and keyboard | `accessibility.rs:3,312,370,411,474,536,578,605`: preset semantics, complete long status, labeled inputs, icon names, atomic navigation collapse, chart values, short-height tab reach and restored trigger. |
| Context-preserving overlays and progress | `statistics_overlay.rs:1`, `loading_bars.rs:1`, `review_context_bar.rs:1`, `presence.rs:1`, `build_information.rs:1`, `workflow_reasons.rs:1`: exercise in-flight changes and focus while background work continues. |
| Input and recovery | `completion_input.rs:1`, `pen_editing.rs:1`, `companion_guides.rs:1`, `review_confirmation.rs:1`, `review_deletion.rs:1`, `persistence.rs:1`: accidental duplicate decisions, pen edits, companion identity, review and draft decisions. |
| Feature entries and semantic components | `setup.rs:1`, `admin.rs:1`, `import.rs:1`, `export.rs:1`, `migration_review_workflow.rs:1`; outside suites, `theme.rs:684,714,762,780,796` and `dataset_inspector.rs:1045,1087,1597,1822,1893` check real widgets, menu bounds, preview/state ordering. |

## 7. Recurring friction and target gaps

These commits document past regressions or improvements. They identify rewrite risks; they do not establish that those bugs persist at HEAD.

| User-visible risk | Historical and current evidence | Implication |
|---|---|---|
| Narrow layouts hide the actual decision or attribution | `49788d3` measured action overflow; `d5b3b8a` kept compact review identity/phase. `workspace_overflow.rs:322` in the suites. | Test width, height, localized text length and custom bindings together. |
| Loading looks like lost work or a save | `e2e35c4` stabilized bars; `6e79616` removed subsequent loading noise. `docs/ui-design-guidelines.md:98`. | Couple image pixels, identity and editable data in one display transition. |
| Commands are hard to find or read | `02afc7a` repaired shortcut names/search/layout; `4d9a04b` repaired embedded shortcut contrast; `591b006` removed zoom widgets while retaining discoverability. `docs/ui-design-guidelines.md:484`. | Use one action catalog across labels, search, shortcuts and overflow. |
| Context leaks across activities | `c6a6c0a` scoped saved feedback; `34ce100` made preferences global and allowed independent stats scope. `setup.rs:790`, `docs/ui-design-guidelines.md:294,325`. | Model session, dataset, assignment, workflow item and overlay scope separately. |
| Dense charts and hover lose meaning on touch | `5df1796` repaired mobile statistics/activity navigation. `ui_tests/suites/accessibility.rs:536`, `docs/ui-design-guidelines.md:347`. | Give every hover value a focusable or touch-operated equivalent. |
| Pointer compatibility events can duplicate edits | `fa364cf` normalized browser pen input; `docs/ui-design-guidelines.md:149`, `docs/stylus-input.md:1`. | Physical-device input ordering and cancellation are release evidence. |
| egui identity and geometry consume engineering time | Placeholder zero-height panel, explicit auto-ID skips and cached-height repaint correction in `app/shell.rs:111,135,160`; actual glyph/shortcut width verification in `ui_tests/suites/workspace_overflow.rs:163,356`. | Browser flow layout, stable DOM keys and browser focus can replace much of this work. Keep the observed behavior, including one command location. |
| Semantic output needs separate maintenance from painting | Manual widget info, icon paths, contextual names in `panels/app_bar.rs:185,285,489`; canvas controls in `panels/workspace_actions.rs:260`. Historical observations and implementation sequence in `docs/archive/plans/ui-beautification.md:1`, `docs/archive/plans/beautification/README.md:1`. | Use native buttons and SVG glyphs with decorative paths hidden; test by accessible role/name. |

Archived target stories ask for stylus support, offline labeling/sync, independent labeling/agreement and tutorials; the target also contemplated sharing Rust UI across native/browser clients. Current limitations include no shipped browser offline annotation/conflict flow, no operational independent multi-annotator workflow, no rendered tutorial example images and no certified physical stylus/browser pair. Review supports explicit buttons/shortcuts; swipe is not an established action. Treat each as a product decision with a separate acceptance test. Do not infer support from legacy actions or presets. `docs/archive/labello.md:26,34,59,201,211,232`, `README.md:100`, `panels/overlays.rs:6`, `missing_objects.rs:16`, `crates/labello-domain/src/keybindings.rs:97`.

## 8. Rewrite recommendations

**Routes.** Give durable destinations URLs: `/login`, `/connection`, `/about`, `/datasets`, `/datasets/new`, `/imports/new`, `/imports/:jobId`, `/datasets/:id/annotate`, `/datasets/:id/review`, `/datasets/:id/inspect?image=:imageId` and `/datasets/:id/admin/:section`. Use the seven UX-34–41 section names (UX-38 is a dialog). Keep migration and corrections as activities within work routes. An inspect link can identify an image; a work link should resolve authorized current assignment state before exposing editing. Do not claim an item just by previewing a URL. A route change, Back, dataset switch and sign out should use the same draft/lease decision logic. Basis: `setup.rs:761,785,828`, `work_items.rs:317,351`, `app/selection.rs:202`.

**Overlays and history.** Represent Statistics as an optional overlay on the active route, with its scope separate from work dataset. Back should close it and restore the invoker without remounting the workspace. Maintain a nested-dialog policy for dirty settings; keep a single active blocking decision. Keep presence, More and field options transient. Overnight tab, reload, session loss and direct URL without a prior invoker need explicit recovery paths. Basis: `panels/workspace.rs:75`, `app/shell.rs:69`, `statistics.rs:50`, `panels/overlays.rs:43,829`.

**Component and state ownership.** Put tokens in CSS custom properties and keep image overlay colors in a shared renderer palette. Use native HTML controls, semantic landmarks, tables, fieldsets and live regions for the shell. Pick one accessible dialog/menu implementation after testing nested overlays, focus restoration and mobile scrolling. Reserve Canvas 2D/WebGL for image geometry. Give tool types a contract for drawing, hit testing, cursor/gesture policy, accessible object summary, inspector editor, actions and validation. Keep authorization, provenance and task completion on the backend. Key controls by durable object/action ID. Keep view state, assignment/draft state and image decode readiness independent. Basis: `workspace_canvas.rs:56`, `panels/inspector.rs:28`, `work_items.rs:68,153`, `docs/ui-ownership.md:1`.

**Accessibility and device gate.** Target WCAG 2.2 AA and retain the stricter product target-size, keyboard and viewport contracts in §4. Verify keyboard-only end to end in real browsers, automated role/name/state assertions and a named screen-reader/browser pairing before publishing support. Keep an accessible object list synchronized with canvas selection; offer numeric or keyboard edits where feasible. Test pointer capture, release outside canvas, cancellation, undo, pen-first/touch-first pinch, duplicate compatibility events and no palm annotation on a physical tablet. Emulation is a useful early check. Basis: `docs/ui-design-guidelines.md:141,157,187,360`, `docs/stylus-input.md:1`.

**Stack shortlist for a prototype.** These are proposed combinations and engineering judgments, not measured performance claims. Compare them with the same image, object count, input trace and unsaved-draft navigation sequence. The hot path is editing the canvas while DOM controls and accessible selection stay synchronized (`workspace_canvas.rs:56`, `docs/ui-design-guidelines.md:149`).

| Candidate | What to prototype | Trade-off to measure |
|---|---|---|
| React + TypeScript + React Aria Components | Accessible menus/dialogs and inspector forms, with an imperative canvas controller and external assignment state | Familiar component boundaries for agents; verify pointer moves do not rerender the entire tree, and portaled dialogs restore focus to remounted triggers. |
| Vue + TypeScript + Reka UI | Typed composables for workflow state, declarative panels, canvas controller outside deep reactive data | Compact templates suit forms; bound reactive observation of large geometry arrays and verify popup/keyboard scope. |
| Svelte + TypeScript + Bits UI | Plain DOM components, small inspector/tool adapters, canvas actions | Direct DOM integration fits the drawing controller; evaluate team fluency, third-party component coverage and long-term test readability. |

Start the comparison with one vertical slice: open a role-authorized dataset, edit a box, rotate a tablet or resize to compact, open Stats, return to the same object, then navigate away with unsaved changes. Include a failed save, late response and keyboard-only pass. Record frame timing, command dispatch count, focus destination and whether the server received the intended mutation. This exercises the interactions behind `ui_tests/suites/workspace_overflow.rs:103,356`, `statistics_overlay.rs:1` and `persistence.rs:1` in the suites directory.

## 9. Product owner decisions

1. **Which links may another team member open safely?** Recommend shareable Inspect image links and Admin section links with fresh authorization. Resolve work links against the recipient's own assignments. Current role and transition boundaries are in `app/selection.rs:202` and `setup.rs:785`.
2. **Should analytics interrupt work?** Keep it over the current assignment, with independent dataset scope and exact focus/selection restoration. Consider a standalone analytics destination only if a separate reporting use case warrants it. `docs/ui-design-guidelines.md:325`.
3. **Which tablets and assistive technologies earn a support claim?** Select named physical devices, OS/browser versions and a screen reader. Make critical workflow tests on those combinations part of the release gate. `docs/ui-design-guidelines.md:149,187`.
4. **Which controls can yield canvas space?** Keep primary decisions, item phase, side toggles and fit/refocus reachable. Move secondary commands into More with the current focus behavior. `docs/ui-design-guidelines.md:67,210,287`.
5. **Are offline work, swipe review or tutorial images launch requirements?** Recommend a parity release first; separately scope each addition, including conflict handling for offline writes and an alternate input for gestures. `README.md:100`, `docs/archive/labello.md:34,59,201`.
6. **Which languages and themes must ship?** Recommend English/dark for parity. Externalize product strings and semantic color roles now; test expanded labels, mixed-direction dataset content and chart number formatting before adding locales. `glossary.rs:1`, `theme.rs:184`, `ui_tests/suites/accessibility.rs:312`.
7. **What must survive a rewrite rollout?** Recommend existing personal bindings, pan modifier, recoverable drafts and task-specific vocabulary. Decide on a versioned draft reader or explicit old-client recovery window before switching the entry point. `panels/overlays.rs:43,369`, `docs/ui-ownership.md` sections “Browser persistence” and “Global preferences and statistics scope”.
