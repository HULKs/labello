# Labello UI and design guidelines

These are the acceptance criteria for the web client in `apps/labello-web`.
[UI implementation](ui-ownership.md) names the code that owns each rule.

The visual identity is Touchline. Its palettes are in [themes.css](../apps/labello-web/static/themes.css) and shared tokens are in
[`app.css`](../apps/labello-web/src/app.css). The
[design record](archive/plans/frontend-rewrite/design/design-system.md) explains
the choices and has the component and stroke details. If it disagrees with the
code or this page, the code and this page apply.

## Product rules

- Give the image and the current decision visual priority. Each work screen has
  one primary decision, at the bottom right at every width.
- Graphite is the default. The other dark themes are Touchline plum, Ember,
  Tidewater, Floodlight, Helix’s Autumn and Autumn Night, Gruvbox Dark Medium
  and Catppuccin Frappé, Macchiato and Mocha. The light themes are Catppuccin
  Latte, Paper and Porcelain. Filter by name or by light or dark in Settings.
  Use semantic tokens for chrome. Completion gains contrast
  with its surface as work approaches done.
  Keep annotation colors, glyphs and the black halo consistent across themes.
- Show a state in the chrome with a shape and a word. On the image, state changes
  only the stroke form: solid, dashed, dotted or dash-dot. Draw class colors over
  a black halo. Pair class labels with their glyphs.
- Configure each administrative operation in one panel with suggested values,
  live validation and one action button. Show counts, warnings and losses inline.
  Keep dry runs, plans and publication steps internal.
- Use sentence case and the [glossary](glossary.md) names. Product text lives in
  `src/lib/strings/en.ts`.
- Build hierarchy from type and spacing. Only floating content has a shadow.
- Use motion to explain a change the user made. Respect reduced motion. Canvas
  edits, zoom and fit follow the pointer without animation.

## Layout

Compact is below 600 px, Medium is 600 to 1287 px and Wide starts at 1288 px.
Heights below 480 px are short.

- On Wide, the Workflow panel and Inspector sit beside the canvas. Below that they
  open as drawers that return focus to the control that opened them.
- Keep the decision bar in view and the canvas usable at short heights. Use
  labeled icon buttons and wrap the controls to keep editing actions visible.
- When the canvas resizes, keep automatically framed selections in view. After
  manual navigation, preserve the user's zoom and pan. Place live box labels
  outside the handles and omit the label when no side has space for it.
- The page never scrolls horizontally, except inside a labeled data region.
- Truncate or wrap long names deliberately and keep the full value accessible.

## Inspector

The Inspector follows what is selected on the canvas. Keep navigation on the
left, selection details on the right and the primary decision in the work bar.

- Show switch suggestions in the Workflow panel while editing. If closed, flag
  its toggle without moving the canvas or taking focus. Keep the message in
  place while the next image and refreshed choices load in the same workflow.
  Only the current suggestion can be acted on. An empty queue shows the
  suggestion above the decision bar.
- Start the Inspector closed in Annotate and Review. Keep the user’s choice
  when advancing to the next item. Show the selected object, its source,
  relevant fields and the object list. Include conversion guides, review
  changes and reasons when applicable. Read-only views keep context and suppress edits.
- Inspect describes the open image. Its Inspector starts closed and groups
  overlay filters, history and image details in tabs. Keep the viewport tools
  in place when the panel opens. The image list and Inspector can collapse
  independently from 1024 px. Narrower screens use drawers.
- A class glyph belongs with the class label in Inspect. Keep box corners
  clear so only keypoints look like points. Use the same point shapes and
  halo as the work canvas. Timeline thumbnails show only geometry at display
  resolution, with the filename and count accessible on the link. Keep
  keyboard focus visually distinct from selection and center the position
  rail between the thumbnails and the image.

## State and safety

- Distinguish loading, empty, failed, stale and refreshing. Keep loaded data on
  screen during a refresh. Never show zero in place of an unknown count.
- Put a validation message or failure next to the field or panel it concerns, with
  the next available action.
- Say **Saved on this device** and **Saved to server** only after each has happened.
- Ask before discarding input. A failed save preserves the input. If the write's
  outcome is unknown, edits can stay locked until its receipt is recovered.
- Hide account-scoped content while the session is being checked.

## Interaction and accessibility

The client targets WCAG 2.2 AA plus these rules:

- Every action has one name and one activation path, whether it starts from a
  button, shortcut, menu or command search. Completion actions need a fresh press:
  holding a key completes at most one item.
- Interactive targets are at least 44 by 44 px, except dense table and filter rows
  inside a 44 px trigger. The Inspect position rail and resize grip can use a
  24 px wide column on precise pointers. Keep separate targets at least 44 px
  high and retain the full 44 px width when any coarse pointer is available.
- Text contrast is at least 4.5:1, or 3:1 for large text. Control borders, focus
  rings and canvas handles have at least 3:1. Color is never the only cue.
- Signing in, choosing work, editing geometry, deciding, administering, importing
  and exporting all work from the keyboard.
- Dialogs and modal drawers trap focus, close with Escape and restore focus.
  Text fields, menus and dialogs suppress workspace shortcuts.
- Icon-only controls and changing states have complete accessible names. Status
  changes use the shared live regions without taking focus.
- Content stays reachable at 200% browser zoom and with enlarged text.

Pen and touch rules are in [stylus input](stylus-input.md). Labello makes no
support claim for a named screen reader until its critical workflows have been
run with recorded browser, system and reader versions.

## Verification

Exercise the production route in Chromium with the panels affected by the change
open. Cover 320x568, 390x844, 600x800, 1288x820, 1440x1000 and 320x320 at device
pixel ratios 1 and 2, plus 390x844 at 3. Include actual 200% browser zoom for
critical workflows, long content, failure states and a keyboard-only pass with
initial focus, tab order and restored focus.

`npm run test:e2e` covers the emulated part of this matrix. Emulation is no
evidence for physical devices, browser zoom or spoken output. See
[verification](verification.md#web-client) for the commands and the
[accessibility record](archive/plans/frontend-rewrite/ledger/accessibility.md)
for what has been observed.
