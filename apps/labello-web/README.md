# Labello web client

The Svelte 5 and TypeScript client of the frontend rewrite. It is under
construction and not deployed: the egui client in `apps/labello-wasm` remains
the product until cutover. Today it implements the bounding-box Objects pass
slice: acquire, display and confirm, with every acquisition outcome. The
claimed object's image shows in the shared canvas viewport, view only.

## Stack

- **SvelteKit in single-page mode** with `@sveltejs/adapter-static`
  (`fallback: 'index.html'`, `ssr = false`). The output is a static bundle with
  hashed immutable assets under `_app/immutable/`. At cutover, Caddy serves it
  on the same origin as `/api` and falls back to `index.html` for history
  routes (F4). That Caddy fallback and the immutable-asset cache headers are
  cutover work (packages 28 and 44); the current deployment does not serve this
  bundle. There is no Node server in production. SvelteKit was chosen over a plain
  Vite router for typed route parameters, `beforeNavigate` for the shared
  draft and lease decision path, and shallow routing for the query-state
  Statistics and Settings overlays (area 15).
- **Generated contract.** `crates/labello-contract/api.d.ts` is generated from
  the Rust OpenAPI document. Only `src/lib/api/contract.ts` imports it and the
  recorded fixtures. `src/lib/api/client.ts` wraps `openapi-fetch`, adds the
  session CSRF header and maps failures once. `src/lib/api/decode.ts` checks
  responses at the trust boundary; unknown union members fail the TypeScript
  check until the client handles them.
- **Server state** uses TanStack Query (session, sign-in options). Lease
  commands go through one coordinator per tab,
  `src/lib/work/box-objects.svelte.ts`; routes never claim on mount or release
  on unmount. Opening a work URL reserves nothing: work starts only from
  **Start labeling**. The shell reports the route to the coordinator, and
  leaving the workflow cancels automatic checks and ignores late answers:
  nothing a late answer would have changed, including the live-region
  announcement, reaches the workspace the user moved to. The workspace shows,
  and decides on, only the object of the workflow on the current route.
- **Styling** is Tailwind v4 with shadcn-svelte (Bits UI) components wired to
  the Touchline tokens in `src/app.css`. Dark only. Product strings live in
  `src/lib/strings/en.ts`.

## Design system and action catalog

The Touchline tokens in `src/app.css` follow
`docs/archive/plans/frontend-rewrite/design/design-system.md`: `--lb-` custom
properties first, then the shadcn-svelte slots that point at them, then both
exposed to Tailwind through `@theme inline`. Atkinson Hyperlegible Next and
Mono are self-hosted from `@fontsource-variable` packages, so the bundle loads
no third-party font and a future CSP needs no font origin.

- `src/lib/components/ui/` holds the shared components on Bits UI: buttons,
  segmented controls, the dropdown menu, dialogs and drawers, tooltips,
  popovers, the table, form fields, toasts and live regions, the touchline,
  the completion grid, class chips and state glyphs.
- `src/lib/design/palette.ts` builds the renderer palette once per dataset
  revision: class colours, glyphs, the black halo and the canvas stroke forms.
  Class chips read the same object as the overlay will.
- `src/lib/actions/catalog.ts` is the one action catalogue: ID, glossary name,
  description, default shortcuts, context and overflow priority, keyed to the
  server's persisted keybinding IDs. Screens offer actions through the
  registry in `registry.svelte.ts`; buttons (`ActionButton`), the More menu
  (`ActionMenu`), the overflowing bar (`ActionBar`), command search
  (`CommandSearch`, Ctrl+K or ⌘K) and the keyboard all read it, and every
  activation goes through `ActionRegistry.activate`. Text fields, menus and
  dialogs suppress workspace shortcuts; a drawer accepts only its own toggle.
- Completion actions follow one activation contract, enforced by
  `activation-gate.ts`. They are the decisions that advance (Confirm & next
  and its variants) and every other control that sends a workflow command:
  Start labeling, Check again, Reload object and Retry confirmation.
  - Keyboard: a focused button's Enter or Space, or the action's shortcut,
    acts on a fresh keydown only. Auto-repeat and held keys never act, and a
    key release never does: completion buttons cancel the browser's own key
    click.
  - Pointer: a mouse, touch or pen click acts only for its own press, and only
    if that press began while the action was available.
  - All clear: once a completion fires, the next one is admitted only after
    every key and pointer press that was down at any moment since has been
    released. Held or overlapping presses confirm at most one item; release
    everything and press again.
  - Buttons, shortcuts, command search, the More menu, form submission,
    scripts and assistive technology all take this path, with the press that
    started them. A form submits for the press being handled: Enter in a
    field on its fresh keydown, Space on the submit button on its keydown
    rather than its release, a click only for a press that began while the
    form could start. An activation without a press needs only an available
    action and a clear gate.
    Components never call the work coordinator's commands directly; a unit
    test (`command-routing.spec.ts`) fails if one does.
  - A key whose keyup is lost does not hold the gate forever: window blur and
    a hidden page forget every press. On Apple platforms with Meta keyup
    suppression (macOS, and iPadOS with a hardware keyboard), releasing Meta
    ends the keys pressed while Meta was held, which never get a keyup there;
    other held keys stay down.
- Product strings, including action names, live in `src/lib/strings/en.ts`.

In development, `/dev/gallery` shows every component with sample content and
live sample actions. It renders without the session shell. Production builds
answer 404 there and drop the gallery module, which `npm run check:bundle`
verifies. `npm run test:e2e` captures the gallery at desktop, iPad, phone,
200% zoom, 320×568 and 320×320, and checks that the page never scrolls
horizontally; set `LABELLO_GALLERY_SHOTS` to a directory to keep the captures.

## Canvas and the box editor

`src/lib/canvas/` is the annotation canvas (decision 04). It is a pure editor
over a draft model: it persists nothing and sends no command. The workspace
loads a draft into an editor and receives every committed edit through
`onChange`; draft storage and command coordination stay with their owners.

- **Editor registry.** `editors/registry.ts` resolves the server's kind
  descriptors (`GET /capabilities`) against the editors bundled with this
  build, keyed by kind ID and payload revision. A kind without an editor, at
  another revision, or whose draft schema lacks the editor's fields is listed
  read-only with a reason. The core names no kind: an `EditorModule`
  (`editors/module.ts`) supplies its kind key, geometry name and a factory for
  its editor, overlay, object list and optional inspector, and
  `defineEditorModule` erases its types once on registration. Hosts such as
  `editors/EditorCanvas.svelte` render whatever the module returns. The box
  tool (`tools/box/`) is the first editor; a new task type adds one module to
  `bundledEditors`. A test-only polyline module (`src/lib/test/polyline/`)
  proves a kind registers without a core change.
- **One transform.** Geometry is stored and edited in original-image pixels.
  `transform.ts` maps them to CSS pixels of the viewport (`screen = image ×
scale + offset`); the image, the overlay and hit testing all use it, so
  swapping the Data Saver preview for original detail changes neither zoom,
  pan nor geometry. `tools/box/codec.ts` normalizes to the wire format and
  builds `EditorChange` lists.
- **Viewport.** `Viewport.svelte` owns navigation (wheel, pinch, middle or
  Ctrl drag, pan mode, Fit, Refocus), pointer capture and cancellation
  (Escape, `pointercancel`, lost capture, a resize, and every navigation
  request: Fit, wheel, zoom steps, panning or Refocus discard an unfinished
  gesture even when the view is already at its zoom limit).
  Switching an editor to read-only also discards it, and undo, redo and
  edits are no-ops while read-only. Hit tolerance is 24 CSS pixels for
  mouse and pen and 44 for touch, at any zoom and device pixel ratio. A held
  pen keeps its gesture while two fingers navigate; after the first pen hover
  or press, fingers never draw.
- **Box tool.** A pure begin/update/commit/cancel reducer with the CNV
  gesture contract, keyboard geometry on the focused canvas (arrows move 1
  original pixel, Shift 10, Alt resizes the right or bottom edge, Enter adds a
  box where drawing is allowed), and grouped, bounded undo (`history.ts`: edits
  to one box within 600 ms are one step). `BoxOverlay` draws the Touchline
  stroke forms in screen pixels; `BoxObjectList` is the accessible listbox
  that mirrors selection and shows list focus as a dotted ring on the image;
  `BoxGeometryFields` edits x, y, width and height in original pixels.
- **Image loading.** `image-source.svelte.ts` fetches the Data Saver preview
  (`encoded-preview?profile=data_saver_v1`) and, on the explicit Load original
  detail action (`L`), the original (`detail`). Both are legacy routes outside
  the generated contract; the cutover must keep them. Sizes are bounded (16 MiB
  preview, 64 MiB and 32 megapixels original), decoded dimensions are checked
  against the server's headers, the previous picture stays until the next one
  has decoded, and every object URL is revoked.
- **Golden vectors.** `golden/box-geometry.json` holds hand-computed vectors
  for the transform, wheel, hit priority, gestures, keyboard steps and the wire
  codec. Vitest runs them through the reducer and the renderer; Playwright
  replays the gestures with real pointer events at device pixel ratios 1, 2 and 3. The wire cases mirror `BoundingBox::validate`, so a Rust test can read
  the same file.
- **Harness.** In development, `/dev/canvas` hosts the editor with a drawn
  frame (`?scene=sample|dense|empty`, `count`, `mode=overview|objects|readonly`,
  `vector=<gesture index>`, `size=WxH`). Production builds answer 404 there.
  `e2e/canvas-perf.e2e.ts` measures dense scenes there: hit-test time, input
  to next frame, dropped frames and heap over repeated claims
  (`LABELLO_CANVAS_PERF_COUNTS`, `LABELLO_CANVAS_PERF_CLAIMS`,
  `LABELLO_CANVAS_PERF_OUT`). Package 42 qualifies the numbers.

## Content Security Policy

`build/index.html` boots the app with an inline `<script>` that SvelteKit
generates, and its content changes with each build. A policy with
`script-src 'self'` blocks it and the page stays blank. Before Caddy sends a
CSP for this bundle, the cutover must allow that script, for example with
SvelteKit's `kit.csp` in `hash` mode or a header that carries the build's
script hash. `'unsafe-inline'` is not an acceptable fix. No CSP is sent for the
bundle today.

## Commands

Use the Node.js version in `.nvmrc` and npm, the pinned `packageManager`.
Install only with `npm ci`; dependency changes go through the frontend package
owner so the lockfile has one writer.

```sh
npm ci
npm run dev            # http://127.0.0.1:8081, /api proxied to 127.0.0.1:8080
npm run check          # strict TypeScript and Svelte
npm run lint           # Prettier and ESLint
npx playwright install chromium
npm run test:unit      # Vitest: node unit tests and Chromium component tests
npm run build && npm run check:bundle
npm run test:e2e       # Playwright against MSW scenarios
npm run test:e2e:live  # Playwright against a disposable real server
```

The dev server uses port 8081 so it matches the default `browserOrigins` in
`labello.server.example.toml`; stop Trunk first. Start the API from the
repository root with `cargo run --locked -p labello-server`. Set
`LABELLO_API_ORIGIN` to proxy elsewhere.

## Scenarios

In development, `?scenario=<name>` replaces the server with a named MSW
scenario for that tab, and `?scenario=live` returns to the proxy. The switcher
below the page lists them. Scenario code, MSW and its worker never reach
production builds, which `npm run check:bundle` enforces.

| Scenario           | Behavior                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `claimed`          | One object to confirm, then the queue is empty                                                                           |
| `empty`            | No objects need confirming                                                                                               |
| `blocked`          | Recorded `workflowDisabled` reason                                                                                       |
| `retryLater`       | Objects still being prepared                                                                                             |
| `conflict`         | The first confirmation has a stale revision; reload, then confirm                                                        |
| `duplicateReceipt` | The first confirmation commits but its response is lost; the retry reuses the operation ID and gets the original receipt |
| `errorEnvelope`    | Recorded `forbidden` error envelope                                                                                      |
| `signedOut`        | Signed out with local sign-in offered                                                                                    |

Every scenario starts from `crates/labello-contract/fixtures/box-object-responses.json`,
which the `labello-api` box-object test records from the real server. Scenario
sessions use a placeholder CSRF value; no fixture or test carries a credential.

## Live mode

`npm run test:e2e:live` expects `target/debug/labello-server`. Build it with
`cargo build --locked -p labello-server` from the repository root, or set
`LABELLO_SERVER_BIN`. The setup writes a configuration with a temporary
datasets root, loopback development login and the preview origin, starts the
server, and removes the root afterwards.

The npm test commands use Python 3 to select free loopback ports. Set
`LABELLO_E2E_API_PORT` and `LABELLO_E2E_WEB_PORT` to pin the live servers,
`LABELLO_E2E_SCENARIO_PORT` for scenario tests, or `LABELLO_VITEST_API_PORT`
for component tests.

The live journeys hold a real session, so they record no trace, video or HAR, which would capture
the CSRF value and session cookie. A failure keeps a screenshot and the error
context. Authenticated seeding runs inside the page, so the CSRF value never
reaches Playwright's call logs. The journey signs in,
seeds one box through the current administration routes, then acquires,
displays and confirms it across a stale revision and replays the committed
confirmation. Two more journeys hold the automatic acquire after a
confirmation, leave through the Labello link and come back with Back or open a
different workflow, then release it and check that the live region stays
empty.
