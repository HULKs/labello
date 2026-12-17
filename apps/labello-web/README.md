# Labello web client

This guide covers development of Labello’s Svelte 5 and TypeScript client.
See the [documentation index](../../docs/README.md) for user guides and the
[release gates](../../docs/deployment.md#release-gates) for deployment checks.

## Stack

- **SvelteKit in single-page mode** with `@sveltejs/adapter-static`
  (`fallback: 'index.html'`, `ssr = false`). The output is a static bundle with
  hashed immutable assets under `_app/immutable/`. [Caddy](../../docs/deployment.md#caddy) serves it on the same
  origin as `/api` and returns `index.html` for application routes. There is no
  Node server in production. SvelteKit was chosen over a plain
  Vite router for typed route parameters, `beforeNavigate` for the shared
  draft and lease decision path, and shallow routing for the query-state
  Statistics and Settings overlays (area 15).
- **Generated contract.** `crates/labello-contract/api.d.ts` is generated from
  the Rust OpenAPI document. Only `src/lib/api/contract.ts` imports it and the
  recorded fixtures. `src/lib/api/client.ts` wraps `openapi-fetch`, adds the
  session CSRF header and maps failures once. `src/lib/api/decode.ts` checks
  responses at the trust boundary; unknown union members fail the TypeScript
  check until the client handles them.
- **Server state** uses TanStack Query. Every
  command that changes a lease or work item goes through one coordinator per
  tab, `src/lib/work/coordinator.svelte.ts` (see
  [Work commands and drafts](#work-commands-and-drafts)); routes never claim
  on mount or release on unmount. Opening a work URL reserves nothing: work
  starts only from **Start labeling**. The shell reports the route and the
  signed-in user to the coordinator, and leaving the workflow cancels
  automatic checks and ignores late answers: nothing a late answer would have
  changed, including the live-region announcement, reaches the workspace the
  user moved to. The workspace shows, and decides on, only the object of the
  workflow on the current route.
- **Styling** is Tailwind v4 with shadcn-svelte (Bits UI) components wired to
  the Touchline palettes in `static/themes.css` and semantic utilities in
  `src/app.css`. Settings applies a browser-local color theme immediately.
  Graphite is the default. Product strings live in
  `src/lib/strings/en.ts`.

## Shell, routes and identity

In the full app bar, Search actions and Statistics come first, with the
workspace streak beside Statistics. Presence, Activity (when available) and
connection status follow. The account menu sits at the far right and shows
only the avatar when space is tight. The compact bar keeps the same order
for the three live indicators.

The signed-in shell lists active lease holders from `GET /presence`. In a
workspace it shows holders in that dataset. The dataset list shows holders
within the account’s grants. Avatar requests omit credentials and referrers,
and fall back to initials. The workspace streak opens Statistics and reports
both confirmed-item goals, the sampled server UTC day and the last update from
`GET /datasets/{id}/stats/me`. It moves into the navigation drawer on compact
screens. A dataset event, reconnect or UTC rollover refreshes the sample.
A connection failure labels the last available sample. A membership denial
clears it until the server supplies a fresh sample.

- **Routes** (decision 15): `/login`, `/about`, `/datasets`, `/datasets/new`,
  `/imports/:jobId`, `/datasets/:id` (opens the first screen the roles reach),
  `/datasets/:id/annotate`, `/review`, `/inspect` and
  `/datasets/:id/admin/{overview,people,schema,automation,images,snapshots,exports}`.
  `src/lib/navigation/access.ts` decides each gate from the
  session and `GET /datasets`: Annotate needs annotator, Review reviewer,
  Inspect any role, Admin data admin, creation routes a server administrator.
  The server authorizes every read. A 401 makes the shell ask `GET /me` again,
  except for replies to a retired workspace. An unknown dataset and one
  without a role read the same.
- **Browser titles.** Annotate and Review show the destination, the authorized
  dataset name and Labello in the tab. While checking access or denying a
  route, the shell resets the title to Labello.
- **Deep links survive sign-in.** A signed-out visit to a protected route goes
  to `/login?next=<path>`; `next` is accepted only as an in-app path
  (`navigation/next.ts`). GitHub sign-in passes the same path as `returnTo`.
  The sign-in page shows only the methods `GET /auth/options` advertises;
  local administrator sign-in appears only when the server offers it, which
  it does on loopback development servers only.
- **Statistics and Settings** are overlays held in the address bar
  ([Statistics scope](#statistics), `?settings`) through SvelteKit shallow routing.
  The route underneath never remounts: Back, Escape and Close all close the
  overlay, return focus to the control that opened it and restore the page's
  scroll position. The dialog stays open until the address bar changes.
  This lets a second keyboard action reopen a dismissed direct link.
- **Account boundary** (`identity/identity.svelte.ts`). Every read that only
  one account may see is cached under `['account', userId]`. When the tab's
  account changes (sign-out, expiry, another tab signing in as someone else),
  the previous account's queries are cancelled and removed, the work
  coordinator stops, and the `DraftOwnership` seam is told. Drafts are never
  deleted for an account change. Tabs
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
- **Session feedback.** Starting a session check or observing an account
  change clears notifications, their actions and both live regions. An
  earlier screen's delayed results cannot announce or run those actions
  after the boundary, even when the same account returns. The account-switch
  notice names only the current user.
- **Sign-out** first waits for the work coordinator's writes and leaves its
  work while the session exists (`SessionGuard.prepareSessionChange`). If that
  takes longer than 15 seconds, or the coordinator reports unsaved or unknown
  work, a dialog lets the user keep waiting (or stay signed in) or sign out
  anyway. From departure through the logout response, Annotate and Review
  accept no new work. Choosing **Sign out anyway** also closes the editor
  while logout is pending. Navigating inside the app during that request
  preserves unsaved input and the unload warning. If logout fails, recovery
  still requires a fresh session and dataset grant. A session check or
  account change dismisses an open question without authorizing sign-out
  or starting another wait. A delayed save can
  finish, but the old wait cannot flush or leave a replacement visit, even
  after the same account takes over. The sign-out stays bound to the account
  it was asked for: `POST /logout` carries that session's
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
  connection's `resync` makes every tab refetch. A change replaces even
  an unfinished first read of the affected active queries, including the
  catalog, work availability, scoped Statistics and aggregates. The earlier
  response cannot become the first sample after the change. A pending
  Statistics read whose only remaining observer is disabled can still report
  lost access. Lost frames, a changed server incarnation or an unreadable
  frame also refetch everything. While the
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

## Work commands and drafts

The coordinator implements decision 13 and F6 over `/workspaces` and
`/work/*` (`docs/api.md`, Tab-scoped work):

- **One visit, one workspace.** Starting a workflow opens a workspace handle
  for this document. Leaving the workflow sends `/work/leave` for exactly that
  handle, with the leases it took over, and retires it; the next visit opens a
  fresh one. Commands of a visit run one at a time in its own lane, so a draft
  save reaches the server before the confirmation or departure queued after
  it. A departed visit's lane finishes on its own: a claim still being
  answered is released by the departure behind it, and a hung answer never
  blocks the next visit.
- **Exact leases.** Every command names the lease generation it holds. A
  conflict answer (409) is resolved by displaying again: if the lease moved,
  the view shows where the object is now. An object another tab of the same
  account holds is shown read-only with **Take over**, which sends the
  observed generation. Every later command uses both the assignment ID and the
  generation the takeover returns: a legacy assignment is replaced by a new
  one. The server lease is the only fence: the device holds no reservation,
  so nothing expires or has to be handed back. Tabs announce a takeover on a
  `BroadcastChannel` (identifiers only), so the other tab turns read-only at
  once; a tab that misses the notice is refused by the server, and whatever
  it writes lands only under its own, stale lease.
- **Operation IDs.** A command whose answer was lost is resent unchanged,
  with the same operation ID and expected revision, before anything newer, so
  its outcome is learned rather than guessed. Revisions change with every
  display and commit. When another item is reserved, autosave refreshes the
  revision in advance. A stale revision still needs a fresh display. While a
  confirmation's outcome is unknown the box is locked, so **Retry** never
  sends anything other than what is shown. Its receipt deletes only the
  device record it covers; a newer record is kept and offered when the
  object opens again.
- **Late acknowledgements.** A draft-save answer is matched to its lease and
  edit generation. It records how far the server got and never replaces newer
  local edits.
- **Device drafts.** `src/lib/drafts/` is a new IndexedDB schema
  (`labello-drafts`, F5); drafts from the previous client are never read (A6). A record's key
  is the server origin, user, dataset, task, kind, pass, image, object, and
  the lease: assignment and generation (schema 2). A tab writes only under
  its own lease and reads back only that key. A record the server has not
  acknowledged is never deleted or overwritten implicitly: only an
  acknowledgement or receipt covering that revision, or the user's
  **Discard**, removes it. There is no sweep. The database version is
  bumped with every incompatible layout, so an older build can't open it
  or run its cleanup over these records. Schema 1 records are kept,
  never read as drafts, and offered for recovery when they decode. Records
  are bounded to 8 MiB. Every write and conditional delete is a single
  transaction that resolves on commit (D11). Reading a historical pose draft
  clips image-edge roundoff within the domain tolerance of 0.000001. The same
  normalization applies to the recorded server baseline used for comparison.
  Recovery preserves the other slots and the original IndexedDB record.
- **Restoring.** After the server confirms the exact item, the record of
  that exact lease is restored automatically when its server content still
  matches, with an undoable **Restored unsaved changes** toast offering
  **Discard**. Content that moved on needs an explicit choice: **Keep my
  changes** or **Use current version**. A failed read leaves the item
  uneditable behind **Cannot protect this draft** with **Retry** or
  **Continue without local protection**; nothing continues silently (D12).
- **Recovery.** On every claim and redisplay, unsynced records of the same
  object under any other lease, including schema 1 records, are listed under
  **Changes from an earlier session**: after a takeover, a reload that took
  the object over, or a reassignment. They are never applied on their own.
  **Copy my changes** copies the listed values and keeps the records.
  Overview and Review entries include individual additions, edits, removals,
  source-box decisions and any review comment. If clipboard access fails,
  the recovery panel shows the error next to its actions and keeps the values
  selectable for manual copying. **Discard my
  changes**, from the panel or command search, first opens a confirmation
  listing every entry it covers with its values, as they were when it
  opened. Discard waits for pending writes and deletes only the listed
  revisions. Entries stay visible until deletion commits or the revision
  has already been replaced. A failed deletion leaves the entry available
  to copy or retry. Entries that arrive meanwhile are named in the dialog
  and kept. If another tab settles a listed revision, it disappears from
  the question. The question closes when none of the original entries remain.
  Closing returns focus to the opener or, if it disappeared, the Workflow
  panel button. Copy copies the entries
  listed when it runs. If the scan fails, **Couldn’t
  check this device for earlier changes** offers **Check this device
  again** or **Continue without them**; until one succeeds or is chosen,
  confirming is unavailable and leaving asks first, also while a scan
  runs.
- **Save state.** The accessible save status says **Saved on this device** only after the
  IndexedDB commit and **Saved to server** only after the server acknowledged
  the latest edit. Save failure alerts use the same test. A pending device
  write, an older device copy or declined protection cannot back up the
  current edit. Retrying a failed save after Skip clears the warning once
  the server has the latest edit and leaves the item open for a new decision.
  A delayed save receipt still clears the matching device copy if the
  workspace closed or access changed. It cannot change a new visit or
  delete a newer edit. A write that finishes after the receipt also
  clears its synced copy. Retries skip edits already saved to the server.
  Tabs with BroadcastChannel announce device commits and removals by owner,
  lease key and revision. Draft contents stay in IndexedDB. A matching
  commit on a different lease rechecks the displayed object's records,
  including when it lands during or after the first scan. When a later
  write already replaced the saved revision, the matching server receipt
  still retires that earlier entry across tabs. A receipt naming a different
  operation or the wrong kind of outcome cannot retire the edit. Retry
  sends the same command again. If removing a saved copy fails, the saving
  tab retries and warns that the copy may reappear after a reload. Open
  tabs receiving the notice exclude just that revision from recovery.
  On page exit with a deletion pending, or after a failed cleanup of a
  server save, the client tries to leave a localStorage marker containing
  the device key, revision and reason. A sibling or the next visit can
  finish the exact conditional deletion. Blocked storage or a browser crash
  before page exit can leave a copy for manual recovery.
  Without notifications, claim and redisplay still check the device.
  A missing key retires only its last observed revision. A newer or
  unreadable record does not settle a previously listed entry.
  Leaving the workflow waits for a save or confirmation in
  flight, then continues. Leaving gives the assignment up, so it asks first
  while the server lacks an edit (even one this device holds), a draft
  conflict is open (also after Escape), or any entry is still listed.
  If a late save resolves the last entry while a leave or sign-out question
  is open, the question closes and the user stays in the workspace.
  Closing or reloading the tab warns only for input not yet saved on this
  device.
- **Takeover with input saved nowhere.** When another tab takes the object
  over while this tab has input that is neither on the device nor on the
  server, it stays on screen, read-only, in the same list. Each distinct
  edit gets its own entry. The unload warning stays until the user copies
  or discards the input, the device write finishes or the server confirms it.
  A device write and its in-memory edit share one revision from the moment
  the write is queued. If the user edits again during a write, only the
  latest queued edit for that lease waits behind it. Takeover lists that
  edit once. Discard covers the listed revision even while queued or
  writing. Distinct edits keep their own revisions. Copy leaves the
  device record available.
- **Interrupted work.** A session announcement or loss of access on the
  current workflow stops the visit without sending a final save or leave.
  A 401 or 403 on a request bound to the current workspace also discards
  cached and pending grants. The client binds role-specific availability
  and dataset membership reads (schema, reasons, submitters and scoped
  Statistics) to the current visit or visible recovery entries at request
  time. This includes the first check after going Back to interrupted work
  before Start. The shell checks `GET /me` and `GET /datasets` again and
  offers **Retry** if a read fails. A cancelled read, a denial from a
  retired workspace or a Statistics read for another dataset cannot
  interrupt the current visit. A temporary outage alone leaves the
  current visit available.
  Until access is confirmed, the shell hides the workspace and recovery
  entries and keeps the unload warning for edits saved nowhere. If the
  same owner regains access to that workflow, those edits and earlier
  recovery entries return as read-only values to copy or discard. Starting
  work again requires an explicit action. Sign-out or a different account
  clears the in-memory entries and leaves device drafts with their owner.
- **Seams for the shell.** `follow(route, userId, allowed)` reports the route,
  account and access decision. A different account drops the view and keeps
  the previous owner's drafts. Call `prepareSessionChange()` before logout so the tab
  leaves its work while the session exists, and `saveBarrier()` before a
  managed build reload. The shell registers `workSessionGuard(work)`
  (`src/lib/work/session-barrier.ts`) with `barrier.guard`; it implements
  the `SessionGuard`
  (`src/lib/work/session-guard.ts`): `state()` (`clear`, `saving` or
  `unsaved`), and `saveBarrier()` and `prepareSessionChange()` resolving to
  `{ ok: true }` or `{ ok: false, reason: 'unsaved' | 'failed' }`, never by
  throwing. `unsaved` changes nothing: the shell asks or stays. Both wait
  until the queue is fully drained: no save (with its revision refresh),
  confirmation or recovery scan queued or running, no device write, and no
  edit waiting to be sent, including those queued while they wait. Called
  with a bound (8 s by default), they resolve `failed` if it passes first;
  through `workSessionGuard` they are unbounded, because the shell bounds
  the wait itself and then offers to keep waiting.

## Annotation workspace

`/datasets/{id}/annotate` and `/datasets/{id}/review` mount one workspace,
`src/lib/components/work/WorkWorkspace.svelte`:

- **Layout.** The Workflow panel (workflows grouped by class, with Objects
  and Overview links, available image counts and a checkmark on the selected
  pass) starts open on wide screens. The Inspector (object source, editor,
  list, class and Reset) starts closed in Annotate and Review. The wide layout
  keeps your panel choices as you advance through the queue. The image
  bar centers the pass, kind and workflow across the full canvas width.
  Instructions and Load original detail sit beside the Workflow toggle.
  The decision bar shows editing tools, review comparison, save warnings
  and the primary decision directly. At 1288 px and wider, `W` toggles Workflow
  and `I` toggles the Inspector. On narrower screens they open as drawers
  that return focus to their toggle. Below 600 px the decision bar drops
  shortcut hints. The workspace fills the viewport below the app bar, so the
  decision bar never scrolls away. When save warnings would crowd out the
  image, they scroll inside the bar. Below 480 px high they sit beside
  the decision, with labeled icons to retry a device or server save.
- **Selection.** The Inspector shows the selected box and its dimensions or
  the pose and its point list. The active point has one answer picker.
  Visible and Occluded keep the position or place an unpositioned point in
  the center of the view. Not present answers an eligible optional point
  without a position. The work bar's Occluded shortcut (`H`) toggles a
  placed point or arms the next placement. Its pressed state reflects both.
  `Delete` clears the active answer and keeps that slot selected. Repeating
  it on an empty slot leaves the pose intact. Without an active point,
  `Delete` removes the selected object where permitted. Explicit box and
  pose removal actions appear in the Inspector, and edits support Undo.
  Context objects, required conversion outputs and prediction decisions
  keep their own restrictions. Review comparisons suppress editing.
- **Pass availability.** The Review chooser shows only enabled workflows configured
  for approval and explains this filter. The Workflow panel reads
  `GET /datasets/{id}/work-availability?kind=` for the signed-in account
  under the dataset's query key. A closed pass is muted and locked
  (`aria-disabled`, no link). Hover, focus or tap a locked pass in Annotate or
  Review to see why it is unavailable. The same reason is its accessible
  description even when the tooltip is closed. The current pass and a review pass with a
  visit to go back to stay open. While waiting or during a connection outage,
  every pass stays open and opening it still asks the server. The read is
  refreshed on entry, by `datasetChanged`, by **Check again**, and every 30 s
  while no item is on screen. A refresh also replaces a pending first read
  so an older answer cannot lock a newly available pass. The availability
  read never claims and never resets the queue dwell.
- **Reservation depth.** Annotate and Review read `preloadQueueSize` from
  the dataset schema on entry, on `datasetChanged` and every 30 seconds.
  The coordinator keeps the nearest reservations in order, returns surplus
  items after a decrease and asks for more after an increase. It waits for
  an outstanding decision to identify the next displayed assignment before
  trimming. A reservation that arrives after the displayed item changes
  still counts toward the current limit unless it already opened.
  Queue cleanup and page exit use `unseenOnly=true` so a late release
  cannot cancel a promoted assignment. The server enforces capacity
  on every claim, including when a configuration refresh fails.
- **Continuation.** After a decision the canvas stays mounted through
  acquisition and opening. The last picture keeps its framing and marks, including conversion
  guides and review comparisons, until the next image decodes. This retained
  view accepts no edits or decisions. The client decodes up to four reserved previews ahead and can
  send the nearest reservation with the decision. A matching server display
  opens that editor directly. Review advances through retained forward
  visits first. Its displayed editor opens directly even without a prefetch
  hint, and reads the destination's device drafts before a decision.
  Ranking runs independently of the next item.
  The new tools require the correct lease and decoded image. An empty, blocked or failed queue, another workflow or another
  account drops the retained picture.
- **Editors.** The canvas editor comes from the capability manifest through
  the editor registry, falling back to the bundled box and pose editors.
  Scene adapters (`src/lib/work/scene/`) turn the item into an editor draft
  and every committed edit back into coordinator content (`WorkContent`):
  the focus object's geometry in Objects, additions and removals in
  Overview, annotation changes plus dispositions and comment in review. The
  coordinator saves it on the device and the server. Objects opens each
  displayed lease with the same framing as **Refocus** once its image and editor
  are ready. A conversion frames the dashed source box under the pose, even
  before the first point is placed. Untouched companion boxes frame the linked
  points with at least 8% of each image dimension before the usual focus margin.
  Switching from Objects to Overview fits the entire image, even when both
  passes share it. Edits, saves and loading original detail preserve
  manual zoom and pan.
- **Decisions.** Every decision is a catalog action (`Space` confirms,
  `X` skips, `A`/`D` accept or discard a prediction, `N` marks an optional
  keypoint Not present). They open once the server records the item as
  displayed.
- **Review.** A review is a change list in both passes; in Objects only the
  reviewed object is editable. `O` or the Compare control shows the
  submission read-only over the editor, whose undo history survives. The
  Inspector lists changes, return reasons, the decision still in force and
  the self-review exception. With the Inspector closed, the image heading
  flags self-review before the decision. The Inspector looks up the current round’s submission author for
  the displayed image and workflow. Missing or unavailable attribution leaves
  the review controls available. When the selected pass has no work,
  **Previous** reopens the last eligible review offered by the server. Its
  decision stays in force until the reviewer submits another. A correction needs a change; its comment has a
  2,000-byte budget, and approving sends none. Nothing can be decided before
  the image is on screen. `Y`/`N` decide directly, except on poses, where `N`
  stays with the points.
- **Workflow suggestion (A1).** At each item boundary and when a queue runs
  out the workspace asks `/work/queue-choices`. During editing, the suggestion
  appears in Workflow or flags its closed toggle. The message stays in place
  while the next image and refreshed choices load. **Switch** and **Stay here**
  wait for a current recommendation. If the queue is empty, the suggestion
  appears above the decision bar. It announces politely without taking focus
  and explains the recommended workflow, type and pass.
  **Stay here** starts a fresh count of confirmed assignments. An unanswered
  dismissal uses the original suggestion ID on retry so later confirmations
  still count. When the
  selected pass runs out, the other pass in the same workflow takes priority.
  **Continue with other workflows** opens the suggested pass automatically
  only when the current pass is empty.
- **Touchline.** Inspect, Annotate and Review use the indexed total from
  `GET /datasets/{id}/progress` for the label, counts and segment widths.
  Images with three or more workflows left share one segment. Unreadable
  histories and images with no enabled workflow have separate segments.
  The rail and its popover mark a previous sample as updating during a
  scan and out of date after a failed scan or an unsuccessful refresh.
  On short screens **Open progress** stays in view while Page Up and
  Page Down scroll the counts.
  Inspect, Annotate, Review and the Progress tab retry
  incomplete scans every two seconds, even if a completion event arrived
  before the first response. A ready result or access denial stops polling.

Not present requires schema v4. On v3 the work bar and Inspector explain the
upgrade, the picker option is disabled and `N` leaves the draft unchanged.
Existing answers remain readable and can be cleared or repositioned. If a
changed pose still contains an explicit absence, the server can return
`requiresUpgradedDataset`. The decision bar reports whether the latest change
is saved on this device or held only on the open page.

## Converting boxes to poses

Admin, Automation holds one panel (`components/conversion/ConversionPanel.svelte`,
`conversion/conversion-form.svelte.ts`): which boxes, where the poses go, a live
count with anything that blocks it, and Start conversion. A start whose boxes
changed is counted again; it goes through silently when the count is the same
and shows the new count otherwise. A conversion that created its workflow is
continued by choosing that workflow again. The preview and run history show the
recorded source, destination and copied workflow identities when available.
Activity follows server creation order across pages and shows recorded creation times.

An annotator then gets one source box at a time in the Objects pass, drawn as
it was when the conversion started. Four decisions stay distinct: **Save
object** stores the pose, **Skip for now** keeps partial work and leaves the box
in the queue, **Exclude object** records a reason, and **Submit image** (the
Overview pass) concludes the whole image. If the box changed meanwhile, saving
or excluding confirms its current version. Reviewers change a reason in the
Inspector. In review Overview they can select an eligible excluded source box
and place its pose on the canvas as part of the leased correction. The image
inspector counts canonical posed and excluded guides, shows pending guides,
and reports Overview confirmation separately. Discoveries show their pose and
linked box versions, derivation and companion status. Review receipts belong
to the exact linked box version.

In annotation Overview, select a resolved source box and choose **Revisit source
box** to edit it. Resolving the guide returns to the leased image. A discovery
has its own Save, edit and removal commands. Only **Submit image** finishes
Overview. Replacing an independently edited companion asks for confirmation
against the displayed pose and box versions.

A converted pose needs at least one visible or occluded point with a position.
For a one-point conversion, **Not present** and `N` are disabled even when the
template marks the point optional. Place the point and press Space to save.
If you cannot locate it, choose **Exclude object** and confirm the reason.
Use **Skip for now** to defer that decision. On multi-point poses, `N` still
marks eligible optional points as absent.

With a one-point template, a second click on blank image space saves the
preceding discovery. The device record keeps the first change and the intended
next placement separately. If the device cannot record the pending action,
the workspace explains that nothing was sent and keeps the placement open.
A retry after a lost response in the live workspace sends the same
operation. After its receipt, the editor redisplays the lease and opens the
next placement for editing. A reload creates a new workspace and requires an
explicit takeover of a held lease. After a confirmed save, recovery offers
only the unsaved next placement with its coordinates. If the previous save lost its reply, compare
the displayed discoveries with the remembered input. Selecting a placement and
restoring it creates a local draft. Saving that draft is a separate decision.
A different account cannot restore this input.

Ordinary box annotation shows the linked pose points of an untouched derived
companion. Drawing replaces the selected box at its displayed version. In
Overview **Next guide** focuses the next pending box after the server saves
the current draft. The last box enables **Submit & next**. Predictions show
the displayed suggestion’s confidence. During a scoring focus interval, a gold
bolt names the rewarded pass and a pulsing outline marks its link. The outline
stays steady with reduced motion. Only the rewarded pass includes the bonus in
its accessible description. A legacy task-wide interval still marks the whole
workflow and describes the bonus on both links.

The server accepts a pose only when every point has an answer and one is on the
image. A scene adapter's `unfinished` says what is missing beside the decision.

## Administration and settings

`admin/+layout.svelte` mounts `AdminShell` per account and dataset. It owns the
section navigation and one `ConfigurationEditor` that every section edits. Save
sends all staged changes as one revision-checked write. A conflict offers to
reapply them on top of what someone else saved. Staged changes stay on the
device, keyed by account and dataset, and are restored only after the server has
authorized the person again. A section that doesn't edit the configuration
(exports, snapshots) renders inside the shell and ignores the editor.

Admin → Automation → Work queue shows **Queue diagnostics** for the saved
configuration. The counts come from whole-image progress. The final-review
count covers full-coverage images awaiting approval on their last workflow.
Independent coverage requires a configured reviewer for each pending object
and someone who can still review Overview independently after those decisions.
The panel distinguishes missing Reviewer grants from cases that may need the
existing review exception. It does not check who's online, reserve work or
grant exceptions. Changes in People take effect after Save.

The panel reports images awaiting Overview and all images awaiting review,
including those that still need other workflows. The median time to completion
starts at first assignment, including prefetch. The mean starts at first
display. Both need completion times for all enabled workflows. Today's count
uses UTC. Eligible age uses the oldest task update or dataset creation among
currently open candidates with a grant and no conflicting lease. Open waits use the latest submitted state for review and the last
Objects confirmation for Overview, or submission for an object-free review.
They can include time spent working. A missing duration shows **No data**.
The switch rate uses up to 4,096 recent first displays of assignments across
full-coverage images and enabled workflows. It counts workflow changes
between successive displays for the same account and role up to five minutes
apart, divided by the sum of those intervals in hours. This estimates active
time and cannot distinguish manual switches from accepted suggestions.
Completions inside the same display window use those active person-hours.
The first assignment after a workflow switch is timed from display to
confirmation when both are recorded.
Separate counters show how often workers chose **Switch** among explicit
**Switch** and **Stay here** responses during active work. The server also
counts final Overviews advanced ahead of the first reservation. These
counters reset when the server reopens the dataset.

Class and workflow IDs are generated and fixed. In Admin → Schema, open a pinned pose workflow to edit its template. Changing labels, descriptions or colors keeps the current pin. Changing point IDs, order, required flags, permitted states or connections creates a revision. The panel lists each old point’s destination and each addition. Confirm that mapping before saving. Existing poses and drafts keep their recorded layout. After saving other configuration changes, the panel rereads the template. If its pin and contents are unchanged, staged template edits are preserved and structural changes require fresh confirmation. A changed template or an unverified read requires explicit reload.

Image uploads (`lib/admin/image-upload.svelte.ts`) belong to the admin area: they
continue while another section is open and stop when the area closes.

Settings is the shell's overlay. The theme picker applies its browser-local
choice across tabs. `PreferencesEditor` stages account shortcuts and work
preferences. The action registry follows only what is saved. Specs of these
classes are `*.svelte.spec.ts`, because the Node project compiles runes for the
server, where `const copy = $state.snapshot(value)` keeps the live object.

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
  In Inspect, annotation and review, the wheel zooms around the pointer,
  pinch follows the midpoint between the fingers, and `+` and `-` zoom
  around the centre of the viewport. All respect the same pan and zoom limits.
- **Box tool.** A pure begin/update/commit/cancel reducer with the CNV
  gesture contract, keyboard geometry on the focused canvas (arrows move 1
  original pixel, Shift 10, Alt resizes the right or bottom edge, Enter adds a
  box where drawing is allowed), and grouped, bounded undo (`history.ts`: edits
  to one box within 600 ms are one step). `BoxOverlay` draws the Touchline
  stroke forms in screen pixels; `BoxObjectList` is the accessible listbox
  that mirrors selection and shows list focus as a dotted ring on the image.
- **Image loading.** `image-source.svelte.ts` fetches the Data Saver preview
  (`encoded-preview?profile=data_saver_v1`) and, on the explicit Load original
  detail action (`L`), the original (`detail`). Both routes are
  outside the generated contract. Sizes are bounded (16 MiB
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
  `LABELLO_CANVAS_PERF_OUT`).

## Design system and action catalog

The document loads the chrome tokens from `static/themes.css` and applies
the saved palette with `static/theme.js` before first paint. `src/app.css`
owns the shared tokens, maps them to shadcn-svelte slots and exposes them
to Tailwind through `@theme inline`. Atkinson Hyperlegible Next and
Mono are self-hosted from `@fontsource-variable` packages, so the bundle loads
no third-party font.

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
  dialogs suppress workspace shortcuts. A drawer accepts only its own toggle.
  When a source box or recovered placement has focus, Space selects that
  radio option and the arrow keys move between options.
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

## Inspect

`/datasets/:id/inspect` browses every image of a dataset in a grid or a table
(`src/lib/components/inspect/`, decision 12).

- **URL state.** Search, workflow, status, class, event actor and change, the
  UTC day range, sort, view and the selected image live in the address bar
  (`inspect/filters.ts`). Return reasons never do. Back closes an open image
  and returns to the same list position; leaving the route and coming back
  restores it through a SvelteKit snapshot.
- **Navigation.** The grid opens with the latest recorded change first and
  flows continuously across dates, including images without history. The rail
  shows the image position and total. Drag it, focus it and use arrows, Page
  Up/Down, Home or End, or open the count to jump to a one-based position.
  Status order groups images by the first status in lexical order across
  configured workflows. Path order uses a continuous grid.
- **Justified rows.** The grid and viewer navigator lay out uncropped images
  from the first response's ordered aspect ratios. Each row has a common
  height and variable widths. A short last row stays left aligned. Very
  narrow images keep a 44 px hit area. `inspect/timeline.ts` builds a row
  index when the width or catalog changes. Scrolling and jumping look up
  rows by pixel or image position even when their page is absent.
- **Bounded window.** `inspect/window.svelte.ts` requests positions in the
  filtered order with a generation-bound seek token. It keeps eight pages of
  50 tiles by default, protecting the visible range, selection and neighbours.
  Rapid scrolling cancels obsolete reads. A stale continuation restarts the
  query. On stream resync, a sequence gap, a restart or a fallback poll, Inspect
  rechecks the list generation. A dataset change hides thumbnail marks, reloads the open image's
  annotations and offers **Refresh** without moving the list.
- **Image first.** Beside an open image on wide screens (from 1024 px) the
  list is a narrow navigator, by default 24% of the width within 280–416 px,
  and the image takes the rest of the width and the height of the detail
  column. Opening a grid tile anchors its center at the same screen height
  when the list narrows, within the available scroll range. Dragging the
  separator preserves a visible selection without pulling a scrolled-away
  selection back into view. When the grid beside the image overflows, the
  resize grip sits above the position rail. Otherwise the grip uses the
  full divider height. They share a centered 24 px column with no extra
  padding beside the thumbnails. Touch-capable devices keep a 44 px column.
  The separator
  resizes the list by pointer or with the arrow keys (Shift for larger steps,
  Home and End for 240 px and half the width, Enter or a double click for the
  default). The width is a browser-local share in `localStorage`
  (`inspect/navigator-width.ts`); denied, missing or invalid storage uses the
  default. **Hide images** still collapses the list. Narrower screens keep the
  drawer layout.
- **Thumbnails.** `inspect/thumbnails.svelte.ts` fetches grid thumbnails three
  at a time, visible rows first, and aborts those that leave the rendered
  window. While the selected image's preview is being fetched no new
  thumbnail starts. Ready thumbnails stay in memory for scrolling back, bounded by the larger
  of 240 or the unique rendered tile count. Rendered tiles stay pinned; shrinking
  the window immediately evicts older unshown tiles to that bound. A change of
  account or dataset aborts every request and revokes every URL. A Busy answer is retried at most three times; other failures show
  **No preview** until the tile leaves and returns. During fast scrolls the
  client requests visible thumbnails and defers nearby ones. A tile starts
  with the average color of its server-provided ThumbHash or a neutral fill
  when the page or hash is missing. Visible hashes are decoded before nearby
  ones. Filenames remain accessible during loading. After decode a
  separate canvas draws committed boxes and poses in the class palette.
  Its resolution follows the displayed tile size and device pixel ratio.
  Visible points are filled circles and occluded points are hollow diamonds.
  The thumbnail shows only geometry, including on hover and keyboard focus.
  Class names and glyphs appear in the open image. A black rim separates
  the colored strokes from busy backgrounds. All keypoints draw above the
  boxes and bones. A solid frame marks selection. A dashed frame follows
  keyboard focus, even when it moves to a different thumbnail. Both frames
  sit outside the image so marks along the edges remain visible.
  Workflow and class filters narrow these marks. Toggle them with **Show annotations on thumbnails**.
  Each link keeps its filename and an accessible count of all matching marks
  even when the preview reaches its
  [drawing budget](../../docs/api.md#dataset-inspection-and-return-to-review).
- **Image detail.** The shared viewport shows the Data Saver preview with
  **Fit** and **Load original detail** (`L`). **Next image** (`J`) and
  **Previous image** (`K`) step through the list. After a short pause the
  viewer preloads the adjacent Data Saver previews in the same account and
  dataset. It never preloads originals. Scrolling the list and refreshing
  the same account preserve the open image, including loaded original detail.
  Data admins see dimensions,
  file size, all known paths and workflow status, and the table's admin
  columns returned with each list page. Every member sees the paged history. A linked
  image outside the current results is shown and marked; an absent or
  forbidden image has its own notice.
- **Return to review** (`inspect/return.svelte.ts`) sends 1–100 completed
  workflows and a reason of at most 2,000 bytes. Reviewers without admin
  access are offered the workflows the member list reports as completed; the
  endpoint decides. A stale image keeps the reason, shows what changed and
  needs a new confirmation with a new request ID. The request is kept in
  session storage, per account, before it is sent, so a lost answer retries
  the identical request even after a reload.
- Inspect draws committed boxes and skeletons when all annotation pages for the selected image have arrived at the same revision. A stale continuation restarts the read.

The Inspector starts closed. **Show inspector** opens **Overlays**, **History**
and **Details** as tabs. The tab stays open while stepping through images.
Overlay selections apply to one image. They intersect class, geometry, workflow
and workflow status, offering only options with drawable marks. **Details**
lists all workflow statuses, including workflows without marks. An unrecognized
geometry kind is listed as unsupported. These display controls leave the image
search and committed annotations intact. Existing marks stay visible during
a background refresh until a complete revision arrives. A network or temporary
server failure keeps the last complete marks with a warning and Retry.
A new return to review needs a current read. Losing access hides the image
and its marks until the denied read succeeds again. A later connection or server
error keeps them hidden. The viewport toolbar spans the image and Inspector so resizing
the list cannot force its controls onto a second row when the panel opens.

Boxes and poses sharing an object group have one class label with its glyph.
Labels and points keep their screen size at any zoom. Visible points are circles
and occluded points are hollow diamonds. On wide screens the image list and
Inspector collapse independently. On compact screens **Browse images** and
**Show inspector** open modal drawers. Escape returns to the opener.
Selecting an image focuses its detail heading.
The count reports the marks selected for display while the image is loading,
unavailable or ready. A visible pose group whose box is hidden keeps the
class glyph and name beside its first positioned keypoint.

## Statistics

`?stats=<datasetId>` opens Statistics over any route
(`src/lib/components/stats/`, decisions A1 and 11). Changing scope from the selector or a
dataset row replaces the current overlay entry. Back closes an overlay opened
from the page. Escape and Close also remove the query from a direct link, so
changing the Inspect view keeps the overlay closed. `?stats=all` and an empty
`?stats` show all accessible datasets. For the dataset named `all`, the query
uses `?stats=%2Fall` (decoded as `/all`, since IDs cannot contain a slash).
Every other ID is the exact query value, including spaces and literal percent
signs, encoded once.

- **Progress** leads with whole images: “N of M images fully labeled” from
  `GET /datasets/:id/progress`, the workflows-left histogram, images outside
  full coverage or with unreadable history, and the last workflow per image
  split by next action, each row linking to Inspect. The whole-image percentage
  rounds down to the nearest integer and is hidden when either count is zero.
  A separate sortable table shows completed and eligible image–workflow
  pairs and the server's share for
  each workflow. A missing share means nothing is eligible. Individual
  image links and paging follow the breakdowns. A running scan
  keeps the previous sample and says “Updating image counts”; the view polls
  until ready and explains a changed image count. Across all datasets there
  is no image count, so the view lists pair completion per dataset.
  The dialog, progress rail and workspace streak share membership checks
  for each account and dataset. Denial on progress, its image list, the
  summary, rankings, charts or the streak clears cached samples and cancels pending
  reads, including those for all datasets together. A connection failure
  cannot restore them. Fresh authorized progress restores the rail even
  if the summary is still unavailable or the dialog closes during Retry.
  A later denial clears the new sample too. A catalog entry without
  any roles grants no access. The scope chooser and aggregate statistics
  follow the set of datasets where the account has a role.
- **Leaderboard** shows the server's podium with “and N tied”, exact points on
  demand for scores, accepted decisions and sample sizes for acceptance,
  and paged rows with exact rank, value and unit. Streak is the current
  run of UTC days meeting either goal among contributors active in the period.
  An unreadable scoring version hides scores only.
- Leaderboard and Activity share the selected UTC period, initially All time.
  The calendar shows confirmed labeling and review activity for the signed-in
  user, everyone in scope or a named contributor. The daily bars, calendar and
  UTC day controls share one selection. Hover over a calendar day, tap it or
  use the date controls to see its total and exact labeled and reviewed counts.
  The calendar grid starts collapsed for up to 31 days.
  All-time totals stay separate from the displayed year's counts. All time
  pages by calendar year, starting with the first recorded activity for the selected dataset scope
  and contributor. Choosing a year keeps it selected as the chart refreshes.
  When the server omits the earliest date, browsing starts in the
  current year and earlier years remain available.
- Contributor history starts with three people ranked for the chosen metric
  and period. Search by name or select the whole ranking. Each line uses the
  server's cumulative totals and opening balance. Use the date or adjacent-day
  controls to read the values, including the sample size for acceptance and
  the balance before the range. Line patterns match the selected-day list.
- The **touchline** on Inspect shares the progress read. On Inspect, Annotate
  and Review, **Open progress** opens Statistics for the current dataset and
  keeps the underlying route, workflow and active item in place.
- Reads sit under the dataset's (or the account's dataset list) query key, so
  `datasetChanged` and `resync` revalidate them, and they refresh after UTC
  midnight. The browser computes no score.
- Image completeness links each image to Inspect and pages by revision. A stale cursor returns the grid to the first page.

## New dataset and import

`/datasets/new` offers three sources in one panel each, with one action
(`src/lib/components/import/`, decision U1):

- **Copy schema** previews a data-admin dataset's classes and workflows pinned
  to its revision. The ID follows the name until edited. If the source moved
  before Create, the preview is read again and creation retries silently when
  the schema is unchanged; only a different schema asks again.
- **Import from folder** chooses a local folder (`webkitdirectory`), starts a
  browser-folder import job and opens `/imports/:jobId`. Hidden files are left
  out. The server answers a start whose destination matches an open import with
  that import, so each start reserves a destination ID of its own; the first
  check replaces it with the chosen ID and reports a taken one on its field.
- **Empty** creates a dataset with the signed-in user as administrator.
- **On the server** offers the import roots available to the signed-in user. Select a root and optional relative folder to open its import settings. For COCO, enter one image path relative to the configured import root, including the selected folder name. A restored draft can retain the server’s file ID for that image.

The import panel uploads while the user fills in the form: files are hashed
with BLAKE3 in a worker, registered 256 at a time and sent in chunks of at
most 8 MiB, each with its own digest and idempotency key. Before registering
or resuming, the client reads the server’s current `uploadChunkBytes` and
uses that smaller limit when configured. A chunk answered
without progress stops the upload with a message instead of looping. One
`ImportSession` (`src/lib/import/session.svelte.ts`) owns an import from the
chosen folder to its end: job, manifest, hashing worker, upload and form.
Leaving the panel aborts its signal, and coming back continues. Browser storage
only holds a recovery copy of the manifest. After a reload the panel asks for
the same folder and resumes from the server's offsets, or adopts the saved
draft when a check already sealed the source. A folder that doesn't match, or
that nothing here can match, sends nothing; the user may start over with it.

Before opening a server folder, **Browse server folders** shows directories in
the selected root grant. On an open import, the staged source browser selects
detected descriptors and COCO representative images from completed files
registered to the job. A representative image selects its folder for that
descriptor. The pickers page through one directory at a time and return to the
first page when the directory, profile or source changes.

Opening an import loads the saved settings before the form accepts edits. If that read fails, Try again repeats it. A missing draft opens a new form only after the server confirms the owned import is queued. Detection suggests a name, ID, format and splits. A suggestion that arrives while the ID field has focus waits until blur. Typing an ID keeps the entered value. Every change runs a dry run with
the draft's current revision about 400 ms after the last edit; a 409 rereads
the draft and checks again without asking. Findings show the server's count
and consequence, a policy choice and an acknowledgement where required. The
summary shows what will be created. **Import** is the only action: chosen
during the upload or a check it waits for them, then commits the checked
draft. A stale commit re-checks silently and asks again only when the
accepted outcome changed. Cancel waits for the server's acknowledgement.

Open a class’s **Labels and workflows** to edit its class ID and the IDs of its box and keypoint workflows. The import updates references between the class, workflows, guide and skeleton together. An envelope takes a padding ratio, minimum padding in pixels and a choice about hidden points. A box-relative template stores the state and normalized position of each named point in skeleton order. The server validates the resulting mapping and its configured limits before publication.

Each finding can show ten occurrences per page. Changing the severity filter starts at page one. Editing a mapping or destination requires fresh acknowledgement of the checked result. Retained envelope parameters keep their saved values when an older draft uses alternate parameter names. Changing settings clears the open examples. Once the server checks the updated import, opening a finding starts on its first page.

## Exports and snapshots

Admin › Exports and Admin › Snapshots (`src/lib/components/delivery/`) render
inside the admin section route.

- **Exports** is one panel: format, classes of the matching workflows (all
  selected), splits and the fallback split. Every change runs
  `POST /datasets/:id/exports/dry-run` about 400 ms after the last edit, and
  the preview shows included, empty, left-out and blocking images, objects,
  source size, omission reasons and blockers. Images an import put in several
  splits get a split choice, and the class numbering can be changed; both are
  part of the previewed options. **Export** submits through a `Submission`
  (`src/lib/submission/`), which pins the options and revision on screen, so
  editing meanwhile neither changes nor repeats the request. A 409
  `staleRevision` checks the pinned options again silently and exports when
  the outcome is unchanged; otherwise the new preview is shown with a notice.
  Recent exports poll while one runs, name who started each, and offer Download
  until they expire, Cancel per running export, and paged details of left-out
  images.
- **Snapshots** lists what a snapshot includes and omits, the dataset's
  snapshots with archive, manifest and single-file downloads, and **Create snapshot** with
  one idempotency key per intended snapshot. The job's progress shows until
  the new snapshot joins the list.

## Predictions and Activity

Admin › Automation shows **Predictions** (`src/lib/components/predictions/`):
the workflows bound to a model with their preparation and latest run, all
prepared ones selected. Every selection change runs
`POST /datasets/:id/predictions/dry-run`; counts and blockers (paused, job
active, unavailable images and more) show inline per workflow, and a failed or
paused preparation says why even when the workflow isn't chosen. **Generate
predictions** uses the same `Submission` as Export.
Without a prediction service (`prelabelAvailable` false) the panel says so
and Generate stays unavailable. Recent runs show progress and counts.

**Prediction preparation** lets a data administrator reset or resume a whole
dataset, one workflow, a model or a workflow/model pair. The panel reads the
current affected counts and paused pairs from the server. Reset requires
confirmation. It removes unused hints, cancels entire matching runs (including
items outside the selected scope), and pauses the pairs. Previously displayed
predictions, saved annotations and provenance survive. Resume enables future
preparation. Deleted hints stay deleted. A changed scope, revision or count
clears the reset confirmation. If the last workflow/model binding is removed,
the entire dataset can still have unused results or matching runs to reset.

The app bar's **Activity** indicator (`ActivityIndicator.svelte`) appears for
accounts that can start jobs (dataset creators and data admins). It reads
every page of `GET /jobs` once, then only the first page and the running jobs
beyond it, in one query shared with the panels (`src/lib/delivery/jobs.ts`).
Changes in access reset the cached pages. Invalidation also rechecks older
conversions that could have resumed. Active conversions stay visible beside
the five most recent runs, regardless of creation time. Activity
shows how many run and opens a list linking each job to its screen, on phones
too. Stream job events revalidate it, and it polls only while something runs.

## Content Security Policy

`build/index.html` boots the app with an inline `<script>` that SvelteKit
generates, and its content changes with each build. A policy with
`script-src 'self'` blocks it and the page stays blank. Before Caddy sends a
CSP, allow that script, for example with
SvelteKit's `kit.csp` in `hash` mode or a header that carries the build's
script hash. `'unsafe-inline'` is not an acceptable fix. No CSP is sent today.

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

From the repository root, `./scripts/verify.sh browser scenarios <filter>` and
`./scripts/verify.sh browser live <filter>` run focused Playwright suites under
the clone-wide browser lock, and `./scripts/verify.sh web` runs the complete
stage. [Local browser runs](../../docs/verification.md#local-browser-runs)
explains when the broad suites run locally.

The dev server uses port 8081 so it matches the default `browserOrigins` in
`labello.server.example.toml`. Start the API from the
repository root with `cargo run --locked -p labello-server`. Set
`LABELLO_API_ORIGIN` to proxy elsewhere.

## Visual evidence

Run from `apps/labello-web` on Linux with `flock`, the locked npm install and
Playwright Chromium installed as above. Use trusted, clean commits. The runner
checks Git status and HEAD before and after capture. It holds the clone-wide
browser lock, starts its own Vite server on an ephemeral loopback port with
the API proxy removed, and uses fresh Chromium contexts with a fixed date,
UTC, US English and Graphite. It accepts no server address, login, dataset
or file inputs. Only the built-in synthetic scenarios run.

```sh
npm run evidence -- inspect
npm run evidence -- annotate
npm run evidence -- review
```

[Journey definitions](e2e/visual/journeys.ts) pair each action with assertions on
visible controls and accessible state. Inspect opens a committed image and its
overlays in `dataAdmin`. Annotate selects a pose point and Review switches to
the original submission in `workbench`. Each run writes two PNGs at 1440×1000
DPR 1, two at 390×844 DPR 3 and a desktop WebM of the interaction, all at
100% zoom. This emulation covers a subset of the
[UI verification matrix](../../docs/ui-design-guidelines.md#verification).

For a comparison, set `BEFORE` to the repository root of another clean worktree
of this clone at a different commit. Run `npm ci` in its web client first.
The current checkout supplies the runner and the after revision. Both versions
must support the selected journey. The runner serves them sequentially without
switching branches, fetching code or installing packages.

```sh
npm run evidence -- compare inspect --before "$BEFORE"
```

Open `index.html` in the printed private `/tmp/labello-evidence-*` directory for
a local gallery. Keep the bundle together and set `BUNDLE` to that directory.
`evidence.json` records the commits, scenario, state, browser version, viewport,
DPR, zoom and SHA-256 of each media file. Recheck it against the same worktrees
before sharing. Omit `--before` for a single revision. Use the same area name
for capture and verification.

```sh
npm run evidence -- verify inspect --before "$BEFORE" --dir "$BUNDLE"
LABELLO_EVIDENCE_BASE_URL="$PUBLIC_BASE" npm run evidence -- verify inspect --before "$BEFORE" --dir "$BUNDLE"
```

Set `PUBLIC_BASE` to a reviewer-accessible HTTPS directory. Pass it through
`LABELLO_EVIDENCE_BASE_URL` as shown above. Keep the address out of command
arguments because npm prints them and writes them to its debug logs before
the runner can validate them. The runner writes `PR.md` with direct links
and `visualEvidence.json` with the corresponding
[PR evidence rows](../../docs/verification.md#local-evidence-record). For
a verified PR head, copy only the reviewed media to `visual/` beside the
private PR draft and use those rows in its `visualEvidence` array. The PR
record requires the exact comparison base and head. Keep the capture manifest
separate from the draft even though both files are named `evidence.json`.
Use a DNS hostname and simple path segments without credentials, queries or
fragments. The environment variable also works during capture. Supply the
same value again when verifying a bundle with Markdown.
Verification rejects stale commits, missing or extra files, changed hashes,
mismatched pair metadata and inconsistent gallery or link text. The hashes
detect accidental changes and do not authenticate the bundle.

Nothing is uploaded or retrieved from the hosting address. Review the captures
for [sensitive content](../../docs/operations.md#redaction), host only approved
synthetic media under the generated filenames, describe the change alongside
the links and check each published link as required by the
[PR evidence rules](../../docs/verification.md#visual-evidence-in-pull-requests).
Capturing is opt-in. The report tests run before `npm run test:unit`.
Run them alone without a browser with `npm run pretest:unit`.

## Scenarios

In development, `?scenario=<name>` replaces the server with a named MSW
scenario for that tab, and `?scenario=live` returns to the proxy. The switcher
below the page lists them. Unhandled scenario API requests return HTTP 501.
The Playwright scenario server and component tests disable the live API proxy.
Scenario runs use half the available CPUs, with one to six workers sharing Vite.
Scenario code, MSW and its worker never reach
production builds, which `npm run check:bundle` enforces.

| Scenario           | Behavior                                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `claimed`          | One object to confirm, then the queue is empty                                                                           |
| `empty`            | No objects need confirming                                                                                               |
| `blocked`          | Recorded `imbalanceLimit` reason                                                                                         |
| `retryLater`       | Objects still being prepared                                                                                             |
| `conflict`         | The first confirmation has a stale revision; reload, then confirm                                                        |
| `duplicateReceipt` | The first confirmation commits but its response is lost; the retry reuses the operation ID and gets the original receipt |
| `lostSave`         | The first draft save commits but its response is lost; the retry resends it unchanged and gets the original receipt      |
| `otherTab`         | Another tab holds the object; it is read-only until Take over                                                            |
| `errorEnvelope`    | Recorded `forbidden` error envelope                                                                                      |
| `signedOut`        | Signed out with local sign-in offered                                                                                    |
| `reviewerOnly`     | Reviewer without the annotator role in `ds`                                                                              |
| `twoAccounts`      | Signed out; each local sign-in alternates between an annotator and a server administrator                                |
| `buildUpdate`      | A newer server build appears, through a stream `resync`, while a confirmation is still saving                            |
| `buildStuck`       | The server reports a newer build even after the reload                                                                   |
| `logoutRejected`   | Every sign-out is rejected with `csrfFailure`; the tab rechecks `GET /me` and stays signed in                            |
| `githubSignIn`     | Signed out with GitHub sign-in advertised; the mocked OAuth round trip signs in at once and returns to `returnTo`        |
| `workbench`        | Dataset `robots`: box, prediction, pose, conversion and review items across four workflows, with workflow suggestions    |
| `dataAdmin`        | A server administrator who is data admin of `robots`                                                                     |
| `inspectStale`     | As `dataAdmin`; the first return to review finds the image changed by someone else                                       |
| `inspectUnknown`   | As `dataAdmin`; the first return to review is saved but its answer is lost                                               |
| `statsBuilding`    | As `dataAdmin`; image counts are still updating, then the dataset grows by 20 images                                     |
| `statsUnsupported` | As `dataAdmin`; scores use a scoring version the server can't read                                                       |
| `importConflicts`  | As `dataAdmin`; another tab moves each import check, import commit and schema copy on once, with the same outcome        |
| `importChanged`    | As `dataAdmin`; the import's outcome changes between its check and Import                                                |
| `importStalled`    | As `dataAdmin`; the server accepts no bytes of an upload                                                                 |
| `exportStale`      | As `dataAdmin`; the dataset moves on once before Export, with the same outcome                                           |
| `exportChanged`    | As `dataAdmin`; an image is reopened between the preview and Export                                                      |
| `exportQuota`      | As `dataAdmin`; the export would exceed the server's archive size limit                                                  |
| `predictionsStale` | As `dataAdmin`; the dataset moves on once before Generate, with the same estimate                                        |

Tests hold a tab's `GET /me`, `POST /logout`, local sign-in or box
confirmation by setting `labello.dev.hold.me`, `.logout`, `.login` or
`.confirm` in that tab's session storage. Each answers as of its arrival: a
held `/me` with the session it read then, and a held sign-out or sign-in has
already changed the session and only its response waits.

Scenario session state lives in localStorage, so every tab of one browser
sees the same signed-in account, as with a real server. `npm run test:e2e`
starts the dev server with `LABELLO_RELEASE_TAG=scenario-web` so the build
scenarios can differ from it; the other scenarios report a development build.
Each scenario runs a small model of the tab-scoped work routes seeded from
`crates/labello-contract/fixtures/workspace-responses.json` and
`box-object-responses.json`, which the `labello-api` tests record from the real
server: one writing workspace per assignment, lease generations, revisions
that change with every display and commit, and operation IDs that return
their original answer. Like the server, a takeover of a legacy assignment
returns a replacement assignment at generation 2. In scenario mode,
`window.labelloScenario` lets a test take the network offline, fail only
`/work/command` (`commandsOffline`), add latency, or hold draft-save answers
after the server committed them. Scenario sessions use a placeholder CSRF value; no
fixture or test carries a credential.

Every scenario also serves the same synthetic dataset content for the feature
screens (`src/lib/dev/data-world.ts`): `ds` with 240 images, `archive` with
1,204 and `robots` with 96, three workflows, status, history and
configuration, with statistics derived from them (`src/lib/dev/stats-world.ts`)
an import and schema-copy server (`src/lib/dev/import-world.ts`) whose
jobs survive a reload within the tab, and exports and snapshots
(`src/lib/dev/delivery-world.ts`), including prediction runs, whose jobs
advance on every read. The scenario administrator has a prediction service.

## Live mode

`npm run test:e2e:live` seeds its datasets with a server built from the last commit
before the old runtime was removed, then upgrades them for the candidate.
`scripts/frozen-reader.sh` builds that server and its replay reader on first use. If the clone
lacks that commit, the script fetches it from the `evidence/wp45-frozen-reader-5f5521ae`
branch. Keep that branch.

The tests expect `target/debug/labello-server`. Build it with
`cargo build --locked -p labello-server` and
`cargo build --locked -p labello-storage --bins` from the repository root, or set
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
the stream from one tab to another. Two more journeys hold the acquisition after a
confirmation, leave through the Labello link and come back with Back or open a
different workflow, then release it and check that the live region stays
empty.
`e2e/live/drafts.live.ts` covers two tabs with takeover and recovery of
the other lease's record, a lost network and a reload, a late acknowledgement, pending
navigation, the unload barrier, and a failed initial draft read. Each journey
seeds its own dataset, so they can repeat against one server.

Set `LABELLO_E2E_PREDICTIONS=1` for the live Predictions check to configure
a disposable model directory and exercise Reset and Resume against the upgraded
dataset. The check reloads the pause state and compares saved annotations before
and after both actions. On a second dataset, a synthetic constant-output ONNX
detector generates an indexed result. The test prepares a run, removes the last
workflow/model binding, and resets the remaining result and run from Automation.

The parity journeys exercise a stopped-server v3 upgrade, completion of an outstanding review, import recovery after restart, competing configuration saves and a failed acquisition after confirmation. The build-change journey delivers a synthetic release identity while a real confirmation response is in flight. The frozen reader captures the baseline. Production comparisons use the [deployed release's reader](../../docs/deployment.md#capture-replay-with-the-deployed-release) instead. The rehearsal verifier compares the baseline and upgraded dataset on separate disposable copies before the fixture admits the writer.
