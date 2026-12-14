# Touchline design system

Phase 2 of the visual design for the Svelte workstation. It turns the chosen
direction into tokens, component rules, a canvas rendering spec and the class
colour rule. The prototypes in [screens/](screens/index.html) apply all of it.

This is archived planning material under
[decisions.md](../decisions.md) Amendment A3. It changes no current behaviour
or normative document. When the Svelte UI ships, the parts that become current
contract move into `docs/ui-design-guidelines.md`.

Sources: [directions.md](directions.md) (phase 1), decisions U1, areas 04, 05,
06, 08, 10, 11, 12, 15 and Amendments A1 and A3,
[completion-balancing.md](../completion-balancing.md), inventory
[15-ux-system.md](../inventory/15-ux-system.md) and
`docs/ui-design-guidelines.md`.

## Contents

1. [What the product owner chose](#what-the-product-owner-chose)
2. [Principles](#principles)
3. [Colour tokens](#colour-tokens)
4. [Type](#type)
5. [Space, radii, elevation, focus and motion](#space-radii-elevation-focus-and-motion)
6. [shadcn-svelte and Tailwind mapping](#shadcn-svelte-and-tailwind-mapping)
7. [Components](#components)
8. [Canvas rendering](#canvas-rendering)
9. [Iconography and class glyphs](#iconography-and-class-glyphs)
10. [Copy and voice](#copy-and-voice)
11. [Class colours: rule and migration](#class-colours-rule-and-migration)
12. [Layout and responsive behaviour](#layout-and-responsive-behaviour)
13. [Re-validate on real frames](#re-validate-on-real-frames)
14. [Changes from phase 1](#changes-from-phase-1)

## What the product owner chose

- **Base:** Direction A, Touchline. Plum-graphite chrome with no green, so
  the camera frame is the only green on screen. Atkinson Hyperlegible. A 4 px
  completeness rail, the touchline, under the app bar on every work screen.
- **From B:** a shape glyph per class, and a live pixel size on the active
  object.
- **From C:** a per-image completion grid on the progress page, beside A's
  table. Selecting a cell opens Inspect for that image.
- **Not adopted:** C's dimming of non-active objects. B's rails, pure black
  chrome, weighted corner brackets and edge guides. C's film strip.
- **Class colours:** a validator enforces the rule below. Existing colours
  that break it are migrated automatically at cutover.

## Principles

1. **The frame is the only green.** No token, state or class colour sits in
   the grass hue band. Green never means anything in the interface.
2. **States live in the chrome.** Bars, lists, the rail and the grid show
   state with a shape and a word. On the image, state changes only the stroke
   form: solid, dashed, dotted, dash-dot. Class hue and state hue never meet.
3. **One primary decision, bottom right.** Every work screen has exactly one
   lilac button, in the decision bar.
4. **Completeness is always in view.** The touchline appears on Annotate,
   Review and Inspect, and uses the same encoding as the progress page.
5. **The panel does the work.** Admin operations are one panel each: fields,
   a live summary and one button (U1). No stages, no wizard.
6. **Quiet hierarchy.** Type weight and spacing carry structure. Panels are
   flush regions divided by rules, not cards. Shadows appear only on content
   that floats.

## Colour tokens

Dark only (F1). Every colour is a CSS custom property with an `--lb-` prefix,
so a light theme can be added later by redefining the same names. Contrast
values are WCAG 2.x ratios against the background named.

### Chrome

| Token | Hex | Role | Contrast |
|---|---|---|---|
| `--lb-ground` | `#16121B` | App background, canvas well | — |
| `--lb-surface` | `#211B28` | Bars, panels, drawers | — |
| `--lb-raised` | `#2B2434` | Hover row, menu, popover, selected row | — |
| `--lb-sunken` | `#120E16` | Text inputs, code, number fields | — |
| `--lb-rule` | `#3B3346` | Decorative dividers only | 1.4:1, never alone for meaning |
| `--lb-edge` | `#7E7292` | Control borders, focusable outlines | 3.8:1 on surface |
| `--lb-ink` | `#EFEAF3` | Primary text | 14.2:1 on surface |
| `--lb-ink-muted` | `#A89FB4` | Supporting text | 6.6:1 on surface, 5.9:1 on raised |
| `--lb-ink-faint` | `#8A7F9B` | Disabled labels, placeholder | 4.5:1 on surface |
| `--lb-signal` | `#C2AEFF` | Primary action fill, links, current nav, selected segment | 8.6:1 on surface |
| `--lb-signal-hover` | `#D4C5FF` | Primary hover | — |
| `--lb-signal-press` | `#AE96F5` | Primary pressed | — |
| `--lb-signal-ink` | `#1A1226` | Text on signal fills | 9.3:1 on signal, 7.3:1 on pressed |
| `--lb-focus` | `#C2AEFF` | Focus ring | 8.6:1 on surface, 9.5:1 on ground |
| `--lb-scrim` | `rgb(10 7 14 / 0.72)` | Behind modal dialogs and drawers | — |

### States

Each state has a fixed shape. Colour alone never carries a state.

| Token | Hex | Shape | Word | Used for |
|---|---|---|---|---|
| `--lb-state-complete` | `#EFEAF3` | Filled circle | Completed | Workflow on image done, fully labeled image |
| `--lb-state-review` | `#C2AEFF` | Hollow circle, 2 px | Awaiting review | Submitted, waiting for a reviewer |
| `--lb-state-progress` | `#A89FB4` | Half-filled circle | In progress | Work underway |
| `--lb-state-pending` | `#A89FB4` | Hollow circle, 1.5 px | Pending | Not started |
| `--lb-state-correction` | `#F2B84B` | Hollow triangle | Needs correction | Returned for changes |
| `--lb-state-warning` | `#F2B84B` | Hollow triangle with `!` | Warning text | Inline warnings, lossy consequences |
| `--lb-state-danger` | `#FF7A7C` | Filled triangle with `!` | Error text | Errors, conflicts, destructive buttons |
| `--lb-state-excluded` | `#A89FB4` | Square with 45° hatch | Excluded | Excluded pair, outside full coverage |
| `--lb-state-saved` | `#A89FB4` | Check | Saved on this device / Saved to server | Save status (CST-10/20) |

Warning amber is 9.4:1 and danger coral 6.7:1 on surface. Both are chrome only.
Warning amber shares a hue family with the Ball class colour. That is
acceptable because states never appear on the image, and a warning always
carries its triangle and its text.

### Completeness ramp

A sequential luminance ramp. Brighter means closer to done. It is used by the
touchline, the progress page histogram and the per-image grid, always in this
order. Segments are separated by a 2 px gap of the surface colour, and every
use has a legend or a text equivalent.

| Token | Hex | Meaning |
|---|---|---|
| `--lb-done-0` | `#EFEAF3` | Fully labeled (0 workflows left) |
| `--lb-done-1` | `#A89FB4` | One workflow left |
| `--lb-done-2` | `#6E6380` | Two left |
| `--lb-done-3` | `#463D52` with a 1 px `--lb-edge` outline | Three or more left |
| `--lb-done-out` | 45° hatch, `--lb-ink-muted` on `--lb-surface` | Outside full coverage |
| `--lb-done-unknown` | Dotted `--lb-edge` outline, no fill | Unknown or needs repair |

In the per-image grid, a cell whose outstanding work is all review gets a
2 px inset `--lb-state-review` ring. That carries the needs labeling versus
needs review split without a second hue.

### Annotation classes

Class colours come from the dataset configuration and must pass the
[class colour rule](#class-colours-rule-and-migration). The default palette
assigns, in class order:

| # | Hex | Glyph | Example class | OKLCH L, C, h |
|---|---|---|---|---|
| 0 | `#FF9A2E` | Circle | Ball | 0.775, 0.164, 62° |
| 1 | `#FF5FD2` | Square | Robot | 0.729, 0.228, 341° |
| 2 | `#FFE45C` | Triangle | Goal post | 0.917, 0.155, 98° |
| 3 | `#7CCBFF` | Diamond | Penalty spot | 0.811, 0.107, 239° |
| 4 | `#FF7A6B` | Inverted triangle | — | 0.732, 0.165, 28° |
| 5 | `#B49CFF` | Pentagon | — | 0.753, 0.141, 294° |
| 6 | `#4FE3E0` | Plus | — | 0.838, 0.123, 193° |
| 7 | `#F7A8FF` | Hexagon | — | 0.836, 0.144, 324° |

The first four are at least 8.0 ΔE (OKLab × 100) apart under deuteranopia and
protanopia simulation. Across all eight, the weakest pair under colour vision
deficiency is orchid and sky (3.8). The glyph is the redundant cue, so the
palette is valid only together with glyphs. Glyphs are not optional.

**The halo.** Every class mark on the image is drawn over a `#000000` halo,
1 px wider than the stroke on each side, in screen pixels. The halo carries
contrast against the image, so the hue does not have to. Every compliant class
colour is at least 7:1 against the halo. This replaces the current guideline's
choice between a black and a white halo: the rule makes black always correct.

**Text on class colour** (the active object tag, class chips with a fill) uses
`--lb-class-ink` `#140E1A`. Every compliant colour gives it at least 6.3:1,
because the rule requires relative luminance of at least 0.30.

## Type

**Atkinson Hyperlegible Next** for all text. It was drawn to keep similar
letterforms apart (I, l, 1; O, 0; rn, m), which matters for class names,
keypoint names and counts read for hours. **Atkinson Hyperlegible Mono** for
IDs, hashes, paths, geometry, pixel sizes and aligned numbers only. No third
face. Display sizes use the ExtraBold weight of Next with tight tracking, so
the headline numbers on the progress page are the type treatment.

Fallback stacks:

```css
--lb-font-sans: "Atkinson Hyperlegible Next", "Atkinson Hyperlegible", system-ui, sans-serif;
--lb-font-mono: "Atkinson Hyperlegible Mono", ui-monospace, "SFMono-Regular", Menlo, monospace;
```

Self-host both families in the bundle (OFL), with `font-display: swap`. The
prototypes load them from Google Fonts.

### Scale

A minor third (1.2) from a 15 px base, rounded to whole or half pixels. Sizes
are in rem so browser zoom and text enlargement work.

| Token | px | rem | Weight | Line height | Use |
|---|---|---|---|---|---|
| `--lb-text-xs` | 12.5 | 0.781 | 400/600 | 1.35 | Keyboard hints, legend, cell tooltips. Never body text |
| `--lb-text-sm` | 13.5 | 0.844 | 400/600 | 1.4 | Table cells, inspector fields, supporting text |
| `--lb-text-md` | 15 | 0.938 | 400/600 | 1.5 | Body, buttons, menus |
| `--lb-text-lg` | 18 | 1.125 | 600 | 1.35 | Panel headings, phase line ("Objects 1 / 2") |
| `--lb-text-xl` | 21.5 | 1.344 | 700 | 1.25 | Section headings |
| `--lb-text-2xl` | 26 | 1.625 | 700 | 1.2 | Page headings |
| `--lb-text-3xl` | 31 | 1.938 | 800 | 1.1 | Summary numbers in panels |
| `--lb-text-display` | 45 | 2.813 | 800, tracking −0.02em | 1.0 | Progress headline number |

Rules:

- Sentence case everywhere. No all-caps labels, no eyebrow labels.
- `font-variant-numeric: tabular-nums` for every count that can change or sits
  in a column.
- Headings use `text-wrap: balance`; body measure stays under 70 characters.
- Mono is sized one step down from the surrounding text (13.5 inside 15) to
  match x-height.

## Space, radii, elevation, focus and motion

### Spacing

A 4 px base. Tokens `--lb-space-1` to `--lb-space-8` are 4, 8, 12, 16, 24, 32,
48 and 64 px. Rows inside panels use 8; groups use 16; regions use 24.
Interactive targets are at least 44 × 44 px (the inspector filter menu choices
keep their 32 px exception inside a 44 px trigger).

### Radii by hierarchy

Radius grows with the size of the object, so a chip, a button and a dialog
never look like the same thing at different sizes.

| Token | px | Applies to |
|---|---|---|
| `--lb-radius-mark` | 3 | Keyboard hints, class chips, grid cells, status glyph boxes |
| `--lb-radius-control` | 6 | Buttons, inputs, segmented controls, menu items |
| `--lb-radius-panel` | 10 | Menus, popovers, toasts, inline notices |
| `--lb-radius-sheet` | 14 | Dialogs, drawers (inner edge only), the statistics sheet |
| `--lb-radius-pill` | 999 | Dataset pill, avatars, presence |
| — | 0 | The canvas and every image. A frame is a frame |

Panels docked to the shell (workflow, inspector, bars) have no radius and no
border, only a `--lb-rule` divider on the inner edge.

### Elevation

Only floating content casts a shadow. Shadows are plum-tinted and deep enough
to separate from a dark ground.

| Token | Value | Use |
|---|---|---|
| `--lb-shadow-float` | `0 8px 24px rgb(6 3 10 / 0.55), 0 0 0 1px var(--lb-rule)` | Menus, popovers, toasts, tooltips |
| `--lb-shadow-sheet` | `0 24px 64px rgb(6 3 10 / 0.7), 0 0 0 1px var(--lb-rule)` | Dialogs, drawers |

### Focus ring

`outline: 2px solid var(--lb-focus); outline-offset: 2px` on `:focus-visible`
for every interactive element. The 2 px offset shows the background between the
ring and a lilac primary button, so the ring stays visible on it. Inside dense
tables and grids the offset is −2 px (an inset ring) so it does not overlap a
neighbour. Focus never relies on colour alone: the ring is a 2 px shape change.
On the canvas, see [canvas focus](#handles-focus-and-hit-targets).

### Motion

| Token | Value | Use |
|---|---|---|
| `--lb-ease` | `cubic-bezier(0.2, 0.7, 0.2, 1)` | All UI motion |
| `--lb-dur-1` | 100 ms | Hover, press, toggle |
| `--lb-dur-2` | 180 ms | Menus, popovers, segmented thumb, toast in |
| `--lb-dur-3` | 240 ms | Dialogs, drawers |
| `--lb-dur-rail` | 600 ms | The touchline advancing |

Motion only answers an action, with one exception, the single orchestrated
moment: when a submission makes an image fully labeled, the touchline's
"Fully labeled" segment grows by its share and the polite live region says
"Image fully labeled. 95 of 240." Nothing else animates on its own. There is no
shimmer, no pulsing and no skeleton loading animation.

Canvas edits (drag, resize, keypoint placement) are never animated. They follow
the pointer exactly. Zoom and fit move instantly.

`prefers-reduced-motion: reduce` sets every duration to 0 ms except opacity
fades, which drop to 80 ms. The touchline jumps to its new width. Drawers
appear in place without sliding.

## shadcn-svelte and Tailwind mapping

shadcn-svelte components read a fixed set of variable names. Define the Labello
tokens first, then point the shadcn names at them, then expose both to
Tailwind v4 through `@theme inline`. Components keep their shadcn names; product
code uses the `lb` utilities for anything shadcn has no slot for.

Note the naming trap: shadcn's `accent` is the hover background of menus and
ghost buttons, not a brand colour. Labello's lilac is shadcn's `primary`.

```css
/* src/app.css */
@import "tailwindcss";

:root {
  color-scheme: dark;
  /* Labello tokens: see design-system.md */
  --lb-ground: #16121b;  --lb-surface: #211b28;  --lb-raised: #2b2434;
  --lb-sunken: #120e16;  --lb-rule: #3b3346;     --lb-edge: #7e7292;
  --lb-ink: #efeaf3;     --lb-ink-muted: #a89fb4; --lb-ink-faint: #8a7f9b;
  --lb-signal: #c2aeff;  --lb-signal-hover: #d4c5ff; --lb-signal-press: #ae96f5;
  --lb-signal-ink: #1a1226; --lb-focus: #c2aeff;
  --lb-state-complete: #efeaf3; --lb-state-review: #c2aeff;
  --lb-state-progress: #a89fb4; --lb-state-correction: #f2b84b;
  --lb-state-warning: #f2b84b;  --lb-state-danger: #ff7a7c;
  --lb-done-0: #efeaf3; --lb-done-1: #a89fb4; --lb-done-2: #6e6380; --lb-done-3: #463d52;
  --lb-class-ink: #140e1a; --lb-halo: #000000;

  /* shadcn-svelte slots */
  --background: var(--lb-ground);
  --foreground: var(--lb-ink);
  --card: var(--lb-surface);
  --card-foreground: var(--lb-ink);
  --popover: var(--lb-raised);
  --popover-foreground: var(--lb-ink);
  --primary: var(--lb-signal);
  --primary-foreground: var(--lb-signal-ink);
  --secondary: var(--lb-raised);
  --secondary-foreground: var(--lb-ink);
  --muted: var(--lb-surface);
  --muted-foreground: var(--lb-ink-muted);
  --accent: var(--lb-raised);
  --accent-foreground: var(--lb-ink);
  --destructive: var(--lb-state-danger);
  --border: var(--lb-rule);
  --input: var(--lb-edge);
  --ring: var(--lb-focus);
  --radius: 0.625rem; /* 10 px, the panel radius; shadcn derives sm/md/lg from it */
  --sidebar: var(--lb-surface);
  --sidebar-foreground: var(--lb-ink);
  --sidebar-primary: var(--lb-signal);
  --sidebar-primary-foreground: var(--lb-signal-ink);
  --sidebar-accent: var(--lb-raised);
  --sidebar-accent-foreground: var(--lb-ink);
  --sidebar-border: var(--lb-rule);
  --sidebar-ring: var(--lb-focus);
  /* charts: the completeness ramp, never class colours */
  --chart-1: var(--lb-done-0); --chart-2: var(--lb-done-1);
  --chart-3: var(--lb-done-2); --chart-4: var(--lb-done-3); --chart-5: var(--lb-state-review);
}

@theme inline {
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --color-card: var(--card);
  --color-card-foreground: var(--card-foreground);
  --color-popover: var(--popover);
  --color-popover-foreground: var(--popover-foreground);
  --color-primary: var(--primary);
  --color-primary-foreground: var(--primary-foreground);
  --color-secondary: var(--secondary);
  --color-secondary-foreground: var(--secondary-foreground);
  --color-muted: var(--muted);
  --color-muted-foreground: var(--muted-foreground);
  --color-accent: var(--accent);
  --color-accent-foreground: var(--accent-foreground);
  --color-destructive: var(--destructive);
  --color-border: var(--border);
  --color-input: var(--input);
  --color-ring: var(--ring);
  --color-lb-sunken: var(--lb-sunken);
  --color-lb-edge: var(--lb-edge);
  --color-lb-faint: var(--lb-ink-faint);
  --color-lb-review: var(--lb-state-review);
  --color-lb-warning: var(--lb-state-warning);
  --color-lb-danger: var(--lb-state-danger);
  --color-lb-done-0: var(--lb-done-0);
  --color-lb-done-1: var(--lb-done-1);
  --color-lb-done-2: var(--lb-done-2);
  --color-lb-done-3: var(--lb-done-3);
  --radius-mark: 3px;
  --radius-control: 6px;
  --radius-panel: 10px;
  --radius-sheet: 14px;
  --font-sans: "Atkinson Hyperlegible Next", "Atkinson Hyperlegible", system-ui, sans-serif;
  --font-mono: "Atkinson Hyperlegible Mono", ui-monospace, Menlo, monospace;
  --text-xs: 0.781rem;  --text-sm: 0.844rem; --text-base: 0.938rem;
  --text-lg: 1.125rem;  --text-xl: 1.344rem; --text-2xl: 1.625rem;
  --text-3xl: 1.938rem; --text-display: 2.813rem;
  --ease-lb: cubic-bezier(0.2, 0.7, 0.2, 1);
}
```

The annotation overlay never reads these variables at draw time. It reads a
`RendererPalette` object (class colours, halo, stroke widths, dash patterns)
built once per dataset revision, shared by Annotate, Review and Inspect
(decision 15, Components). The UI chips read the same object, so a chip and its
mark cannot disagree.

Overrides on copied-in shadcn components, all made in the component files:

- `Button`: sizes `default` 44 px high, `sm` 36 px (only inside dense tables
  with a 44 px row), `icon` 44 × 44. Remove the default `shadow-xs`.
- `Input`, `Select` trigger, `Textarea`: background `lb-sunken`, border
  `input`, 44 px high, radius `control`.
- `DropdownMenu`, `Popover`, `Tooltip`: background `popover`, shadow
  `--lb-shadow-float`, radius `panel`.
- `Dialog`, `Sheet`: shadow `--lb-shadow-sheet`, radius `sheet`, overlay
  `--lb-scrim`.
- `Table`: row hover `raised`; header text `muted-foreground` at
  `text-sm` weight 600, not uppercase.

## Components

### Buttons

| Variant | Fill | Text | Border | When |
|---|---|---|---|---|
| Primary | `signal` | `signal-ink` | none | The one decision per region: Confirm & next, Submit & next, Approve, Submit correction, Create dataset, Export |
| Secondary | `raised` | `ink` | 1 px `edge` | Skip, Previous, Stay here, Retry |
| Quiet | none | `ink` | none, `raised` on hover | Toolbar icons, Fit, Pan, More |
| Danger | none | `state-danger` | 1 px `state-danger` | Delete, Discard changes, Remove. A filled danger button appears only inside a confirm dialog |

- Labels use the glossary action name. A shortcut sits inside the button as a
  `kbd` mark after the label, in the button's own text colour at 75% opacity.
  It is part of the accessible description, not the name.
- **Primary decision button** in the decision bar: at least 160 px wide on
  Medium and Wide, 48 px high, label weight 700. It keeps its position
  bottom right across every pass, so the hand learns the place. While a
  submission is in flight it keeps its label, gains a 2 px progress underline
  inside the button, and is `aria-disabled` (still focusable) so Space cannot
  double-submit.
- Disabled buttons keep their shape and use `ink-faint` text. The reason
  appears as a tooltip and as text beside the decision bar on Compact
  ("Place all required points first").

### Segmented controls

Used for passes (Objects, Overview), view switches (Grid, Table), the review
comparison (Proposed, Original) and source choices in panels. A row of
`radio` buttons in a `radiogroup` with a visible group label. The track is
`sunken` with a 1 px `edge` border; the selected segment is `raised` with a
2 px `signal` underline and weight 600. Arrow keys move the selection; Tab
leaves the group. Every segment is 44 px high. Never more than four segments;
beyond that use a select.

### Menus and command search

One menu implementation (Bits UI DropdownMenu) for More, the dataset pill, row
actions and filters. Items are 40 px, 44 px on touch-sized pointers, with the
label left, the shortcut right in `kbd`. Destructive items sit last, after a
rule, in `state-danger` text. The More menu is generated from the action
catalogue, so its labels and shortcuts are the same ones shown in buttons and
in command search.

### Dialogs

Only blocking decisions are dialogs: transition guard, draft recovery, destructive
confirmation, discard staged admin changes. Max width 32 rem, radius `sheet`.
Title states the decision as a question ("Leave Robot boxes with unsaved
changes?"). Body states consequences in one or two sentences. Buttons are
right-aligned, primary last. Focus goes to the least destructive action. The
switch suggestion is deliberately **not** a dialog (see below).

### Drawers

On Medium and Compact, Workflow opens from the left and Inspector from the
right as modal sheets with a scrim. Width `min(22.5rem, 88vw)`. They close on
Escape, scrim tap, or their own toggle key (W or I), and return focus to their
toggle. The drawer heading repeats the toggle's name.

### Tables

Native `<table>` with `<caption>` (visually hidden when the page heading says
the same). Numbers right-aligned in tabular mono figures only when they are IDs
or sizes; counts use tabular figures of the sans face. Sortable headers are
buttons with `aria-sort`. Row height 44 px, 40 px in Inspect's dense table.
Rows that open something are fully clickable and contain one real link in the
first cell for keyboard and screen readers. On Compact a table becomes a list of
two-line rows, never a horizontally scrolling page.

### Forms and inline validation

- Label above the field, help text below, error below the help in
  `state-danger` with the filled triangle glyph. The field border becomes
  2 px `state-danger`. `aria-invalid` and `aria-describedby` point at the
  message.
- Validate on change for local rules (empty, ID syntax, range, colour) and
  show the server's structured field error (ADM-20) in the same place, keyed by
  code. Do not move focus to errors while typing.
- Warnings use the amber hollow triangle and never block. A blocker that comes
  from the dry run sits on the row it concerns, with a fix when one exists:
  "Too close to field green. Use #1cd1b1" with a **Use #1cd1b1** button.
- Inline triggered options (IMP-25/26) appear only when the dry run finds
  affected data, as a radio group headed by the fact: "312 images have no label
  file." The options name the consequence: "Stop the import", "Mark them as
  needing labels", "Treat them as images with no objects".
- Numeric geometry fields (x, y, width, height) are `inputmode="numeric"`,
  in original-image pixels, mono, with the unit `px` as a suffix, and accept
  arrow keys (±1, Shift ±10).

### Live summary panel

The right column of New dataset, Export and Predictions. A heading ("What
will be created", "What will be exported"), then counts as label/value rows,
then omitted and blocked items each with a cause and a link to the fix. It
updates from the debounced dry run. While a dry run is in flight the previous
numbers stay visible and a quiet "Updating" text appears next to the heading,
announced politely once. Never zero placeholders. The action button sits at
the bottom of this column on Wide and in a sticky footer on Compact, with the
irreversible or lossy consequence written directly above it.

### Toasts and live regions

- One polite live region in the shell for status ("Saved on this device",
  "Image fully labeled. 95 of 240.", "Export ready"). One assertive region for
  errors that block the current action.
- Toasts appear bottom left, above the decision bar, never covering the
  primary button. They hold one sentence and at most one action ("Restored
  unsaved changes" with **Discard**). Undoable notices stay 8 s; errors stay
  until dismissed. Toasts never take focus.

### Touchline (progress rail)

A 4 px bar directly under the app bar on Annotate, Review and Inspect. Five
segments in ramp order, widths proportional to image counts, 2 px gaps. It is
one focusable button (44 px tall hit area overlapping the bar below it,
`aria-label="Dataset progress: 94 of 240 images fully labeled. Open details"`).
Activating it opens a popover with the five counts and a link "Open progress",
which opens Statistics on the Progress tab. It reads the same SSE-invalidated
progress read model as the progress page and shows "Updating image counts"
in the popover while the model rebuilds; the bar keeps its last widths.

### Completion grid

On the progress page, one cell per image in image order, 20 columns at Wide.
Cells are 12 px squares with 2 px gaps and `--lb-radius-mark`, filled from the
completeness ramp, with the review ring where applicable. Above 2,400 images a
cell stands for a bucket of consecutive images and shows the bucket's worst
state; its tooltip names the range. The grid is a `grid` role with
row/column navigation by arrow keys; each cell's accessible name is
"Image 0142: one workflow left, Robot pose needs review". Enter opens
`/datasets/:id/inspect?image=…`, or for a bucket, Inspect filtered to that
range. Hover and focus show the same tooltip. A legend sits under the grid.

### Class chip

A class reference in chrome: the glyph in the class colour over a black halo,
then the class name in `ink`. 24 px high, radius `mark`, no fill. The filled
variant (class colour fill, `class-ink` text) is used only for the active
object tag on the canvas and the class column in the import mapping table.
Text is never drawn in a class colour.

### Switch suggestion

Appears at an item boundary only, after the dwell, as a strip that slides up
from the decision bar (no slide under reduced motion). It does not take
focus, so a repeated Space keeps working in the current workflow and never
triggers the suggestion. It is announced politely. It holds one sentence and two
buttons: **Switch to Robot pose review** (secondary styling; the primary
decision stays the bar's button) and **Stay here**. Stay here, any manual
workflow change, or the next item boundary dismisses it; dismissal starts a
new dwell. Reviewer copy: "Switch to Robot pose review? On 12 available
images, this is the last workflow." Annotator copy: "Robot pose is the last
workflow on 12 images. They'll need review after labeling."

## Canvas rendering

One HTML image plus one SVG overlay under a single viewport transform
(decision 04). All stroke widths, halos, handle sizes, dash lengths and label
sizes below are **screen pixels** and stay fixed across zoom
(`vector-effect: non-scaling-stroke`). Geometry is in original-image pixels.

### Strokes

| Style | Stroke | Halo | Fill | Means |
|---|---|---|---|---|
| Saved | 2 px solid class | 4 px black | class at 8% | Annotation in this workflow |
| Active | 3 px solid class | 5 px black | class at 14% | The current object |
| Context | 1.5 px solid class | 3.5 px black | none | Annotations from other workflows, read-only, when "Show other workflows" is on |
| Draft | 2 px class, dash 8 gap 6, continuous L corners 12 px per arm | 4 px black, same dash | none | Geometry being drawn, not yet committed |
| Suggested | 2 px class, dash 8 gap 6, L corners | 4 px black, same dash | none | Prelabel suggestion, not yet confirmed |
| Guide | 1.5 px `#EFEAF3`, dash 6 gap 6, scales with zoom when unfocused | 3.5 px black | none | Read-only migration or companion source |
| Original (review) | 1.5 px class, round dots 1.5 on 5 | 3.5 px black dots | none | Reviewed submission before the correction, shown behind changed objects |
| Suppressed | 1.5 px `#A89FB4`, dash-dot 10 3 2 3 | 3.5 px black | none | Shown only with "Show suppressed". Tag names the suppressor |

Dashed corners use a continuous L-shaped dash and distribute edge gaps evenly
between corner dashes (existing guideline). The class colour is never replaced
by a state colour; the stroke form is the state.

Draft and Suggested share a stroke form because both mean "not yet confirmed".
They differ in what surrounds them: a draft is always the active object and
has handles; a suggestion that is not active has a hollow glyph marker and no
handles. When a suggestion becomes active it gains handles and the tag reads
"Ball, suggested".

### Skeletons

- Edges: 2.5 px class over 4.5 px black. An edge is drawn only between two
  points that both have a position.
- Visible keypoint: filled circle, radius 5, 1.5 px black halo.
- Occluded keypoint: hollow diamond, 10 px across, 2 px class over 4 px black.
- Not present: no marker and no incident edge.
- Unanswered: no marker; listed as "Unanswered" in the point list.
- Active keypoint: radius 7, white centre, 2.5 px class ring, black halo, with a
  name tag ("Right knee").
- Suggested skeleton: hollow circles and diamonds with dashed edges (dash 6 gap
  4), class colour.
- A linked box (pose with companion) is drawn as Context, with the link shown in
  the inspector, not on the image.

### Handles, focus and hit targets

- Box handles: 8 squares, 10 × 10 px, white fill, 2 px class border, 1 px black
  outer halo. Drawn only on the active object.
- Hit tolerance: 24 px CSS for mouse and pen hover, 44 px for touch. When
  targets overlap, the nearest eligible handle or keypoint wins (decision 05).
- Keyboard focus on the canvas follows selection. When an object has keyboard
  focus but is not the active one (Tab through the object list mirrored on the
  canvas), it gets a 2 px `#EFEAF3` dotted ring 4 px outside its bounds over a
  4 px black halo. Lilac never appears on the image.
- Arrow keys move the selected box by 1 original pixel, Shift by 10. Alt with
  an arrow moves the right or bottom edge (resize); Alt+Shift by 10. Edits
  within 600 ms group into one undo step.

### Tags, glyphs and pixel size

- **Active tag:** a filled class-colour label outside the top-left corner
  (flipped inside or below when clipped by the frame edge): glyph, class name,
  then the live size in original pixels, `106 × 202`, in mono. 22 px high,
  radius 3, `class-ink` text, 1 px black outline. During a drag the size updates
  every frame; it never shows decimals.
- **Glyph markers:** every non-active box carries its class glyph, 10 px, at its
  top-left corner, in class colour over the black halo. A suggestion's glyph is
  hollow. No text label on non-active objects; the inspector list names them.
- **Skeleton tag:** class glyph and class name at the head keypoint on the
  active skeleton only; the active keypoint has its own name tag.
- Tags never cover the active geometry. When the object is smaller than 24 px
  on screen, the tag moves above it with a 1 px leader.

### What the image never shows

State colours, lilac, grid lines, dimming of other objects, glows, and
shadows. The image is never darkened while an item loads; the previous image
stays until the next one is ready (existing guideline).

## Iconography and class glyphs

- **UI icons:** Lucide, imported per icon (`@lucide/svelte`), 20 px in bars,
  16 px inline, stroke 1.75, `currentColor`. It is the shadcn-svelte default and
  covers every needed symbol. Labello-specific icons (bounding box, skeleton,
  stacked image frames for Inspect, panel toggles) are drawn on the same 24 px
  grid and stroke so they sit beside Lucide unnoticed.
- Every icon-only button has a full contextual accessible name and a tooltip
  that includes the shortcut ("Inspector panel (I)"). Decorative SVG is
  `aria-hidden="true"`.
- **Class glyphs:** eight shapes in fixed order: circle, square, triangle,
  diamond, inverted triangle, pentagon, plus, hexagon. A class gets the glyph
  at its index in the dataset's class list, modulo 8. No schema field. Reordering
  classes changes glyphs; the schema editor previews this. Classes 9 and beyond
  repeat glyphs and rely on colour distance alone, and the schema editor says so
  next to the ninth class.
- Glyphs are drawn at 10 px on the canvas and 12 px in chrome, filled (saved)
  or hollow (suggested), always over the black halo.

## Copy and voice

Labello speaks like a careful teammate at the next desk: short, specific,
no ceremony.

1. **Use the user's words** (U1). Images, workflows, classes, objects, points,
   review, export. Never preflight, plan, plan hash, capture, seal,
   publication, lease, projection, job ID, dry run or SSE in the interface.
   "Connected" means the live connection; it is the only technical state word.
2. **Glossary names are fixed.** Objects, Overview, Previous, Skip, Submit &
   next, Confirm & next, Approve, Submit correction, Confirm no objects, Load
   original detail, Show suppressed, Reset. A button and its result share the
   verb: **Export** produces "Export ready"; **Create dataset** produces
   "Dataset created".
3. **Name workflows by their configured name.** "Switch to Robot pose review",
   not "Switch to Pose review" or "Switch task".
4. **Completeness vocabulary** is fixed: "94 of 240 images fully labeled",
   "58 images have one workflow left", "Last workflow on 24 images", "Needs
   labeling", "Needs review", "Outside full coverage", "73% of workflow
   assignments complete (868 of 1,190)". The pair percentage always carries its
   own unit.
5. **Consequences go next to the action**, in one sentence: "Creates a new
   dataset. Nothing is merged into existing datasets." "23 boxes extend past
   the image edge and will be clipped."
6. **Errors say what happened and what to do**, without apology: "Couldn't
   save to the server. Your changes are saved on this device. Retry". Never
   "Something went wrong".
7. **Empty states invite the next action:** "No images need Robot pose review.
   Switch to Ball boxes review (17 images)".
8. **Numbers:** thousands separators, no decimals for counts, UTC labelled
   ("Today, UTC"), pixel sizes as `56 × 56` with a multiplication sign.
9. Sentence case. No exclamation marks. No "please". No ellipsis except on menu
   items that open a further choice ("Copy schema from…").

## Class colours: rule and migration

The rule is checked by the schema editor on every edit (client mirror, ADM-20)
and by the server on save (authoritative), by import when it creates classes,
and once at cutover by the migration. The reference implementation is
[class-colors/class_colors.py](class-colors/class_colors.py); its vectors are
the acceptance tests for the Rust port.

### Definitions

- A colour is a string `#RRGGBB`, case-insensitive. Output is lowercase.
- **Relative luminance Y**: WCAG 2.x, sRGB transfer with the 0.04045 threshold,
  coefficients 0.2126, 0.7152, 0.0722.
- **OKLab and OKLCH**: Björn Ottosson's published matrices (reproduced in the
  reference implementation), from linear sRGB. C = √(a² + b²),
  h = atan2(b, a) in degrees, normalised to [0, 360).
- **Distance**: Euclidean distance in OKLab, ΔE_OK.
- All arithmetic in float64.

### The rule

A class colour is compliant when all four single-colour tests pass:

| Code | Test | Why |
|---|---|---|
| `classColor.haloContrast` | Y ≥ 0.30, which equals at least 7.0:1 against the black halo | The halo carries contrast. A dark class colour also disappears in the hall, on robots and in shadow |
| `classColor.lowChroma` | C ≥ 0.100 | White lines, white posts, the black and white ball and grey robots are everywhere in these frames. A class must never look like them |
| `classColor.tooLight` | L ≤ 0.950 | Near-white pastels read as field lines |
| `classColor.grassHue` | Not (115° ≤ h < 175°). Evaluated only when C ≥ 0.100 | Synthetic and sample carpet greens measure 135° to 164°. The band adds about 20° and 11° of margin |

And one dataset test:

| Code | Test |
|---|---|
| `classColor.tooSimilar` | ΔE_OK ≥ 0.080 between this class's colour and every other class colour in the same dataset |

Errors are reported in the order above, with every failing code (a colour can
fail several). The server's field error carries the code and the parameters
`{ "nearest": "#1cd1b1" }`, and for `tooSimilar`, `{ "classId": "robot" }`.

**Where each test applies.** The four single-colour tests are hard errors on
any save that sets or keeps a non-compliant colour, after migration has run.
`tooSimilar` is a hard error only for the class whose colour is being changed or
added in that save. Existing pairs that the edit did not touch never block a
save, which keeps unrelated edits possible in a dataset that exceeds the
palette's capacity (28 classes, see below).

Not excluded by hue: red and the lilac accent band. Phase 1 reserved them, but
states never appear on the image and every state in chrome carries a shape and a
word, so a red or violet class cannot be mistaken for a state. Removing the
exclusions keeps more existing colours unchanged and leaves more room for
distinct classes.

### Nearest compliant colour

`nearest_compliant(colour, avoid)` returns a compliant colour closest to
`colour`, at least 0.080 from every colour in `avoid`.

1. **Candidates.** Enumerate the OKLCH grid L = 0.66, 0.67 … 0.95 (30 steps),
   C = 0.10, 0.11 … 0.32 (23 steps), h = 0°, 1° … 359°. Convert each point to
   linear sRGB. Discard it if any channel is below −1e-9 or above 1 + 1e-9:
   out-of-gamut points are dropped, never clamped. Otherwise clamp each
   channel to [0, 1], encode to sRGB, and round half up to 8 bits as
   `floor(v × 255 + 0.5)`. Do not use banker's rounding: one grid channel lands
   within 1e-6 of a half. Form the hex, and keep it only if it passes all four
   single-colour tests after rounding. De-duplicate and sort by hex string. This yields exactly
   **27,839** candidates; build the list once and cache it.
2. **Search.** Among candidates at least 0.080 from every colour in `avoid`,
   choose the one with the smallest ΔE_OK to `colour`. Compare distances after
   rounding to 9 decimal places; break ties by the smaller hex string.
3. **Fallback.** If no candidate qualifies, choose the candidate with the
   largest minimum distance to `avoid`, then the smallest distance to `colour`,
   then the smaller hex string.

### Migration at cutover

Input: a dataset's classes in configuration order, each with its colour.

1. **Keep pass.** In order, keep a class's colour (lowercased) if it passes the
   four single-colour tests and is at least 0.080 from every colour kept before
   it. Otherwise queue the class with its first failing code, or `tooSimilar`.
2. **Recolour pass.** In queue order, replace the colour with
   `nearest_compliant(original, assigned)`, where `assigned` is every colour
   kept or replaced so far. A colour that is not valid `#RRGGBB` syntax is
   replaced with `nearest_compliant(next_default(assigned), assigned)`.
3. Write all replacements for a dataset as one recorded configuration change
   (A3), with old colour, new colour and reason code per class, attributed to
   the cutover. Report the per-dataset changes in the cutover log.

Properties the Rust tests must check:

- **Idempotent:** migrating an already migrated dataset changes nothing.
- **Stable:** compliant, mutually distinct colours are never changed.
- **Deterministic:** the result depends only on class order and colours.
- **Order-sensitive by design:** when two existing colours are too similar,
  the earlier class keeps its colour.

### New classes and imports

`next_default(assigned)` gives a new class the first default palette colour
that is at least 0.080 from every assigned colour; if none is, it uses
`nearest_compliant(palette[len(assigned) mod 8], assigned)`. The schema editor
and import both use it. Import's current `generated_color` (the first six hex
digits of a BLAKE3 hash of the class ID, `crates/labello-api/src/handlers/imports/adapters/response.rs:425`)
must be replaced with it, since a hash colour fails the rule about 86% of
the time (measured over 5,000 hashes). Placing classes one at a time this way fits **28** mutually distinct
classes before the fallback applies.

### Test vectors

Generated by `python3 -I class_colors.py`; `--check` asserts them.

Single colours (empty `avoid`):

| Input | Fails | Nearest compliant |
|---|---|---|
| `#5eead4` (egui default teal, h 181°) | — | unchanged |
| `#34d399` (emerald, h 163°) | grassHue | `#1cd1b1` |
| `#22c55e` (green, h 150°) | grassHue | `#0dcaa9` |
| `#2e6f2c` (carpet green) | haloContrast, grassHue | `#40a690` |
| `#ffffff` | lowChroma, tooLight | `#faf2a2` |
| `#000000` | haloContrast, lowChroma | `#31a3b1` |
| `#ff0000` | haloContrast | `#fa6540` |
| `#0000ff` | haloContrast | `#2598fe` |
| `#ffff00` | tooLight | `#fff61b` |
| `#123456` (import test fixture) | haloContrast, lowChroma | `#35a2b7` |
| `#654321` (import test fixture) | haloContrast, lowChroma | `#ae9247` |
| `#c0ffee` | lowChroma, tooLight | `#9cfee4` |
| `#60a5fa`, `#fbbf24`, `#f472b6`, `#a78bfa`, `#ff9a2e`, `#7ccbff` | — | unchanged |

Datasets:

| Dataset (class order) | Before | After |
|---|---|---|
| egui default palette, six classes | `#5eead4 #60a5fa #fbbf24 #f472b6 #a78bfa #34d399` | `#5eead4 #60a5fa #fbbf24 #f472b6 #a78bfa #1cd1b1` |
| Three white classes | `#ffffff #ffffff #ffffff` | `#faf2a2 #93fef7 #ffc4fe` |
| Phase 1 Touchline set | `#FF9A2E #FF5FD2 #FFE45C #7CCBFF` | lowercase, unchanged |

Five of the egui defaults (`crates/labello-ui/src/admin/schema.rs:182`) are
compliant, so most existing datasets keep their colours. Emerald is the one that
moves.

## Layout and responsive behaviour

Breakpoints follow the current `LayoutMode`: Compact below 600 px, Medium 600 to
1287 px, Wide from 1288 px; Short below 480 px high.

```
Wide, Annotate and Review
┌ app bar 52 ─ logo · dataset pill · Annotate Review Inspect ······ activity presence streak ● ⚙ ☺ ┐
├ touchline 4 ────────────────────────────────────────────────────────────────────────────────────┤
├ Workflow 280 ┬ context bar 56: [◧]  Objects 1 / 2 / Bounding box, Robot boxes   tools  [◨] ┬ Inspector 320 ┤
│ classes      │                                                                           │ object fields  │
│ workflows    │                      canvas (image fit, no padding)                      │ object list    │
│ passes       │                                                                           │ actions        │
├──────────────┴ decision bar 64: Previous  Skip  More ·························· [ Confirm & next ␣ ] ┤
```

- **Medium:** both side panels become drawers; the context bar keeps its
  toggles at the edges.
- **Compact:** the app bar collapses to menu, dataset pill, connection and
  presence. The context bar stacks: summary centred above a control row with
  Workflow at the left edge, tools centred, Inspector at the right edge
  (existing guideline). The decision bar keeps the primary button full height
  at the right; Previous and Skip become icon buttons with names; everything
  else is in More. The touchline stays.
- **Short:** the context bar drops to one line, the canvas keeps at least
  60% of the height, and the decision bar stays.
- Admin panels (New dataset, Export) use a two-column layout on Wide (fields,
  live summary) and a single column on Medium and Compact with the summary and
  button in a sticky footer.
- The progress page puts the grid beside the workflow table on Wide and below
  it on Medium and Compact.

## Re-validate on real frames

The palette, halo and thresholds were measured against a synthetic frame and
the sample greens listed above. No HULKs frames were available
(`~/datasets/hslvision/` does not exist on this machine). Before the Svelte UI
ships, check on at least 30 real frames covering the conditions below, and
record the results here:

1. **Grass band edges.** Measure the OKLCH hue of carpet pixels on real frames
   under hall lighting, daylight, mixed warm/cool light, and camera auto white
   balance drift. If any carpet sample falls outside 135° to 164°, move the
   band edges to keep at least 10° of margin, regenerate the candidate list and
   vectors, and rerun the migration rehearsal.
2. **Teal and aqua.** The egui default teal (181°) and palette aqua (193°) sit
   just outside the band. Confirm they stay distinct from carpet under cool
   light, especially in shadowed carpet near robots.
3. **Halo width.** Check the 1 px halo at DPR 1 on low-contrast areas: white
   lines under the yellow goal post class, the orange ball class on a
   motion-blurred ball, magenta robot boxes on red jerseys.
4. **Small objects.** Distant balls of 8 to 14 px: confirm the active tag,
   glyph and live size stay readable and do not cover the object.
5. **Glyph legibility** at 10 px on textured carpet, at DPR 1 and 2.
6. **Overexposed frames.** Confirm the yellow class (L 0.92) separates from
   blown-out white areas.
7. **Colour vision.** Review the first four classes with a deuteranopia and
   protanopia simulation on real frames.
8. **Completion grid at scale.** Check the bucketed grid on a 100,000-image
   dataset copy.

## Changes from phase 1

| Phase 1 | Phase 2 | Why |
|---|---|---|
| Class hues excluded from red (345°–15°) and lilac (240°–275°) as well as grass | Only grass is excluded; red and violet are allowed | States never appear on the image and always carry a shape and a word, so the reservation protected nothing. It also would have forced migration of more existing colours |
| Grass band "about 75° to 170°" in HSL | 115° to 175° in OKLCH, only for C ≥ 0.10 | HSL hue is perceptually uneven; OKLCH is exact, testable and maps the sample greens tightly |
| Halo: black for light colours, white for dark (current guideline) | Always black | The luminance floor makes every class colour light, so black is always the contrasting choice. One halo colour simplifies the renderer |
| Class contrast "at least 6.9:1 against black" (observed) | A rule: at least 7.0:1 (Y ≥ 0.30), plus chroma and lightness limits | A measured property of four colours became an enforceable rule |
| "Robot pose" had its own colour | Robot pose uses the Robot class colour | A workflow is an annotation type for a class; colour follows the class. Box and skeleton are told apart by form |
| Review comparison not specified; current guideline keeps the amber proposed overlay | Proposed is drawn in class colour, the original as a dotted ghost; a Proposed / Original toggle | A3 keeps state colours off the image. Amber would also collide with the Ball class |
| Suggestions in a violet prelabel colour (current guideline) | Suggestions keep the class colour, dashed with hollow glyph | Same A3 rule; dashed already means unconfirmed |
| Completeness grey ramp `#9C93A8 #5C536A #3B3346` | `#A89FB4 #6E6380 #463D52` plus an outline on the darkest | The two darker steps were 2.3:1 and 1.4:1 against the surface; the new middle step reaches 3.0:1 and the darkest gains a 3:1 outline |
| Type scale 12.5 to 37 px | Adds 13.5 px for dense tables and 45 px display; stays a minor third | Inspector fields and Inspect's table needed a step between 12.5 and 15. The progress headline is the one place type is the visual |
| Four example workflows | Five, adding Penalty spot boxes | The brief's class list; the completeness numbers were recomputed to still sum to 240 |
| Switch suggestion shown on the progress page | Shown in the work shell at the item boundary, as a non-focus-taking strip | It is a work-time moment; on the progress page it would never be seen at the boundary |
