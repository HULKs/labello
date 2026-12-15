# UI implementation

`apps/labello-web` is the only browser client. It is a SvelteKit single-page
bundle that calls the API at `/api` on its own origin. Browser storage holds
recoverable drafts and preferences. The server owns workflow state, authorization,
scores and completion.

Paths are relative to `apps/labello-web/src/lib`. The
[client README](../apps/labello-web/README.md) explains the contracts in detail.

| Responsibility | Owner |
| --- | --- |
| Generated HTTP types, transport, response checks | `api/` (only `api/contract.ts` imports the generated contract) |
| Account identity, sign-out, account-scoped caches | `identity/` |
| The shared event stream and refetching | `live/` |
| Build mismatch and managed reload | `build/` |
| Leases, work commands, save and leave order | `work/coordinator.svelte.ts` |
| Canvas continuity between items, picker pass availability | `components/work/WorkWorkspace.svelte`, `work/workspace-data.svelte.ts` |
| Selection, point answers, source and review context | `components/work/WorkInspector.svelte`, registered editor inspectors and `components/work/WorkWorkspace.svelte` |
| Inspect navigation, previews and image details | `inspect/`, `components/inspect/` |
| Committed annotation display in Inspect | `components/work/ObjectImage.svelte`, `components/work/inspection-marks.ts` and the shared pose renderer |
| Drafts on this device and their recovery | `drafts/` |
| Viewport, pointer gestures, image loading | `canvas/` |
| Geometry editors by annotation kind | `canvas/editors/`, `canvas/tools/` |
| Action names, shortcuts, activation | `actions/` |
| Route access and dataset links in the browser | `navigation/access.ts`, `navigation/paths.ts` |
| Staged dataset configuration | `admin/configuration-editor.svelte.ts` |
| Import upload and session | `import/` |
| Submissions that retry one request safely | `submission/` |
| Theme selection | `../../static/theme.js` validates and applies the browser-local choice before app startup and on cross-tab storage changes. `components/settings/ThemePicker.svelte` filters the choices and applies a selection independently of account preferences. Unset, invalid or unavailable storage uses Graphite. |
| Theme palettes | `../../static/themes.css` sets chrome colors and the native color scheme on the document root, including portaled content. |
| Tokens and class palette | `../app.css`, `design/` |
| Product text | `strings/en.ts` |

## Boundaries to keep

- Only the work coordinator sends lease and item commands. Leased-item mutations
  name the lease generation and operation ID. A lost reply is retried unchanged.
- Editors change a draft model. They neither save nor send commands. A new
  annotation kind adds an editor module to the registry.
- Reads that depend on the account use account-scoped query keys. A session change
  cancels and drops them. A late snapshot response can update Activity and
  feedback only while the initiating panel, account and admin access remain current.
- Hiding a control is a convenience. The API authorizes every request.
- Pass the original dataset ID to navigation helpers and API clients. Each
  encodes the ID once as a path segment. SvelteKit already decodes route
  parameters. The role-based landing page at `/datasets/{id}/home` works for
  every ID, including `new`. The shorter `/datasets/{id}` remains available
  except for `/datasets/new`, which opens registration.
- Development scenarios and the component gallery stay out of production builds.
