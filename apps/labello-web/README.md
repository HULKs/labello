# Labello web client

The Svelte 5 and TypeScript client of the frontend rewrite. It is under
construction and not deployed: the egui client in `apps/labello-wasm` remains
the product until cutover. Today it implements the session shell, routes and
identity, and the bounding-box Objects pass slice: acquire, display and
confirm, with every acquisition outcome. The claimed object's image shows in
the shared canvas viewport, view only.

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
- **Server state** uses TanStack Query. Lease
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

## Shell, routes and identity

- **Routes** (decision 15): `/login`, `/about`, `/datasets`, `/datasets/new`,
  `/imports/:jobId`, `/datasets/:id` (opens the first screen the roles reach),
  `/datasets/:id/annotate`, `/review`, `/inspect` and
  `/datasets/:id/admin/{overview,people,schema,automation,images,snapshots,exports}`.
  Screens whose content belongs to later packages render a placeholder behind
  their real gate. `src/lib/navigation/access.ts` decides each gate from the
  session and `GET /datasets`: Annotate needs annotator, Review reviewer,
  Inspect any role, Admin data admin, creation routes a server administrator.
  The client only hides and redirects; every read is authorized by the server,
  and any 401 makes the shell ask `GET /me` again. An unknown dataset and one
  without a role read the same.
- **Deep links survive sign-in.** A signed-out visit to a protected route goes
  to `/login?next=<path>`; `next` is accepted only as an in-app path
  (`navigation/next.ts`). GitHub sign-in passes the same path as `returnTo`.
  The sign-in page shows only the methods `GET /auth/options` advertises;
  local administrator sign-in appears only when the server offers it, which
  it does on loopback development servers only.
- **Statistics and Settings** are overlays held in the address bar
  (`?stats=<datasetId|all>`, `?settings`) through SvelteKit shallow routing.
  The route underneath never remounts: Back, Escape and Close all close the
  overlay, return focus to the control that opened it and restore the page's
  scroll position. Their content arrives with packages 36 and 40.
- **Account boundary** (`identity/identity.svelte.ts`). Every read that only
  one account may see is cached under `['account', userId]`. When the tab's
  account changes (sign-out, expiry, another tab signing in as someone else),
  the previous account's queries are cancelled and removed, the work
  coordinator stops, and the `DraftOwnership` seam is told. Drafts are never
  deleted for an account change; package 29 implements the seam. Tabs
  announce their own sign-in and sign-out on a BroadcastChannel that carries
  no identity. A sibling at once hides every account-scoped screen, the
  account menu and the dataset pill, suspends its work and the event stream,
  and shows a neutral "Checking your session…". Each announcement starts a
  new session epoch: every account-scoped query is cancelled and dropped, and
  only a `GET /me` request started in the current epoch can end the check. An
  answer to an older request, however late, is discarded and the server is
  asked again. A failing read keeps it there with **Check again**; it never
  falls back to the account it showed before. **Identity comes only from
  `GET /me`**: a sign-out or local sign-in this tab makes, whatever its
  response says, is treated like a sibling's announcement
  (`ShellServices.sessionChanged`). It starts a new epoch, is announced, and
  the tab adopts only a `/me` read started after the mutation settled. Every
  tab also remembers the account it last read (in memory, mirrored to its
  own sessionStorage so the GitHub OAuth round trip keeps it) and announces
  whenever its own observation changes, so siblings follow a change found
  anywhere: a GitHub sign-in returning, a focus refetch, an expiry. No value
  is shared between tabs. This cannot storm: each tab announces at most
  once per change it observes, and a sibling that hears one only re-reads
  `/me`. Only the first successful answer to the tab's own announced
  mutation, in that mutation's epoch, is not announced again; a failed read
  or a newer epoch ends that, so a later change still is. A tab opened fresh
  has nothing to compare its first answer with and stays quiet; its
  siblings learn of an account change found only there on their next read.
- **Sign-out** first waits for the work coordinator's writes and leaves its
  work while the session exists (`SessionGuard.prepareSessionChange`). If that
  takes longer than 15 seconds, or the coordinator reports unsaved or unknown
  work, a dialog lets the user keep waiting (or stay signed in) or sign out
  anyway; nothing is dropped without that choice. The sign-out stays bound
  to the account it was asked for: `POST /logout` carries that session's
  CSRF token, and if another tab switched the browser to another account
  meanwhile, nothing is sent and the user is asked whether to sign out the
  account now shown, by name. After every logout response, the first
  `csrfFailure` rejection included, the tab crosses the full session-change
  boundary (new epoch, cancelled reads, announcement, fresh `GET /me`). A
  `csrfFailure` then retries once with that fresh answer's token, for the
  same account only, and the boundary runs again: only
  the server's word that no session exists signs the tab out, and an
  explicit sign-out always lands on plain `/login` (only an expired or
  foreign session adds `next`). If a sibling announces a change while the
  fresh read is on its way, the read is repeated in the newer epoch rather
  than given up. If the same account is still signed in, it says the
  sign-out failed.
- **One event stream per browser** (`live/stream.svelte.ts`, F7). The tab that
  holds the `labello.session-events` Web Lock opens the only `EventSource` on
  `/api/events` and relays each event, with its continuity, to the other tabs.
  When it closes, the next tab takes the lock and connects; the new
  connection's `resync` makes every tab refetch. Lost frames, a changed server
  incarnation or an unreadable frame also refetch everything. While the
  stream is down every tab refreshes its reads every 20 seconds. "Connected"
  in the app bar means this stream. Without Web Locks or BroadcastChannel each
  tab connects on its own.
- **Managed reload** (`build/update.svelte.ts`, AUTH-32). The bundle's build
  identity comes from `LABELLO_RELEASE_TAG` and `LABELLO_SOURCE_COMMIT` at
  build time; without them it is a development build that never reloads
  itself. When `GET /build-information` reports a different known build, the
  tab waits for the save barrier (writes in flight, input not yet saved on
  the device) and for navigation to finish, waits a moment, checks again and
  reloads. It records the target in session storage, so a tab that still
  differs after reloading shows **Reload now** instead of looping.
  **Reload now** waits for the same barrier. A guard that reports unsaved or
  unknown work, or a wait longer than 15 seconds, turns the notice into a
  choice: keep waiting, or **Reload anyway** (unsaved changes may be lost).
  Coordinators register a `SessionGuard` with `barrier.guard`
  (`work/session-guard.ts`): a reactive `state()` for the notice, and
  `saveBarrier()` and `prepareSessionChange()`, which resolve
  `{ ok: true }` or `{ ok: false, reason: 'unsaved' | 'failed' }`; a rejection
  counts as `failed`, as does `undefined` or any malformed answer. Every
  implementation runs the shared contract tests in
  `work/session-guard.contract.ts` (`sessionGuardContract(name, harness)`).
  Writes count until they are answered, whatever route is
  mounted, so leaving the workspace never lets a reload abort a command on
  its way. Session mutations (sign-out, local sign-in) are tracked with
  `barrier.track`, so neither reload path unloads one in flight.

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
| `reviewerOnly`     | Reviewer without the annotator role in `ds`                                                                              |
| `twoAccounts`      | Signed out; each local sign-in alternates between an annotator and a server administrator                                |
| `buildUpdate`      | A newer server build appears, through a stream `resync`, while a confirmation is still saving                            |
| `buildStuck`       | The server reports a newer build even after the reload                                                                   |
| `logoutRejected`   | Every sign-out is rejected with `csrfFailure`; the tab rechecks `GET /me` and stays signed in                            |
| `githubSignIn`     | Signed out with GitHub sign-in advertised; the mocked OAuth round trip signs in at once and returns to `returnTo`        |

Tests hold a tab's `GET /me`, `POST /logout`, local sign-in or box
confirmation by setting `labello.dev.hold.me`, `.logout`, `.login` or
`.confirm` in that tab's session storage. Each answers as of its arrival: a
held `/me` with the session it read then, and a held sign-out or sign-in has
already changed the session and only its response waits.

Scenario session state lives in localStorage, so every tab of one browser
sees the same signed-in account, as with a real server. `npm run test:e2e`
starts the dev server with `LABELLO_RELEASE_TAG=scenario-web` so the build
scenarios can differ from it; the other scenarios report a development build.
Work outcomes start from `crates/labello-contract/fixtures/box-object-responses.json`,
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
confirmation. The shell journeys follow a deep link through sign-in, watch a
role removal close a screen through the real event stream, sign out, and hand
the stream from one tab to another. Two more journeys hold the automatic acquire after a
confirmation, leave through the Labello link and come back with Back or open a
different workflow, then release it and check that the live region stays
empty.
