# Visual directions for the Svelte workstation

Phase 1 design proposal. It offers three distinct directions for the rewritten
Labello frontend. A specimen board renders all three side by side:
[directions.html](directions.html), a self-contained page that needs a network
connection for its Google Fonts.

This is archived planning material. It changes no current behavior or
normative document.

## Brief

- **Subject.** A team-internal annotation workstation for RoboCup Standard
  Platform League camera frames. These are NAO head-camera images of a green
  carpet field with white lines, black-and-white balls, white goal posts and
  NAO robots in team jerseys.
- **Audience.** Student annotators and reviewers working long, focused
  sessions on laptops and on iPads with Apple Pencil, plus a few dataset
  admins.
- **Primary job.** Keep the image and the current object central. Make the
  next action obvious. Make dataset completeness, meaning images with every
  enabled workflow complete, visible at a glance.
- **Fixed constraints.** Dark only, with semantic tokens so a light theme can
  come later. English only. WCAG 2.2 AA plus the product contracts in
  `docs/ui-design-guidelines.md` (44 px targets, keyboard reachability, focus
  return). Phone to desktop. Annotation class colours must stay
  distinguishable over arbitrary camera images, especially the green field,
  and distinct from UI state colours.

## Ground rules shared by all three directions

These come from the subject rather than from taste, so every direction keeps
them.

1. **No class colour in the grass band.** Class hues between about 75° and
   170° would disappear on carpet. The admin colour picker should reject them,
   or warn and offer the nearest allowed hue. This needs a validator in the
   schema editor (ADM-20 client checks).
2. **The halo carries contrast, not the hue.** Measured against grass from
   #2E6F2C to #5DA84F, every candidate class colour reaches only 1.0 to 4.8:1.
   No palette is "readable on green" by luminance alone. Every mark keeps the
   one-pixel black halo from the current guideline. Every class colour in
   these palettes measures at least 6.9:1 against black, above the 4.5:1 rule.
3. **States stay in the chrome, with a fixed geometry grammar on the canvas.**
   Saved, conflict, awaiting review and complete appear in bars, lists and
   progress views with an icon and a word, never as fills on the image. The
   canvas expresses state through stroke form only: solid for saved, dashed
   for draft or suggestion with continuous L-shaped corner dashes, a hollow
   diamond for occluded, and no marker for not present. This keeps class hue
   and state hue from ever competing in the same place.
4. **One completeness vocabulary.** The headline is "94 of 240 images fully
   labeled", then "58 images have one workflow left". Each workflow row shows
   its last-blocker count, split into needs labeling and needs review. The
   outside-full-coverage bucket appears beside the denominator. The pair
   percentage keeps its own unit ("72% of workflow assignments complete").
   Example numbers: 94 + 58 + 51 + 31 + 6 = 240. Last blockers 24 + 17 + 11 + 6
   = 58, of which 37 need labeling and 21 need review.
5. **Monospace only where the guideline asks for it:** IDs, paths, geometry and
   aligned numbers.

## A. Touchline

**Point of view.** A calm instrument for four-hour sessions. Green belongs to
the pitch. The chrome is a plum-graphite, the complement of grass, so the
camera frame is the only green on screen and nothing in the interface competes
with it. Type is Atkinson Hyperlegible, which the Braille Institute designed
to keep similar letterforms distinct for low-vision readers. That suits
students reading class names and point labels for hours. Completeness is a
thin "touchline" that runs along the top of every work screen.

### Palette

| Token | Name | Hex | Role |
|---|---|---|---|
| `--bg` | Night stand | `#16121B` | App ground; a plum-biased near-black chosen as the complement of grass |
| `--surface` | Dugout | `#211B28` | Panels, bars |
| `--rule` | Rule | `#3B3346` | Dividers (decorative only); control borders use `#7E7292`, 3.4:1 |
| `--fg` | Chalk | `#EFEAF3` | Text (15.6:1), and the "complete" state |
| `--muted` | Ash | `#A89FB4` | Supporting text (6.6:1 on surface) |
| `--accent` | Lilac signal | `#C2AEFF` | Primary action and focus; dark text on it at 9.2:1 |

**Classes and states.** Example class colours: Ball `#FF9A2E`, Robot
`#FF5FD2`, Goal post `#FFE45C`, Robot pose `#7CCBFF`. They are drawn from the
warm arc and magenta, plus one ice blue. Green is never a UI meaning, so
**complete is chalk-white**, a solid filled dot. Awaiting review is a hollow
lilac ring, conflict is a red `#FF5A5F` triangle, and saved is an ash check
with text. Red is reserved for conflict, so no class may use the 345° to 15°
band. The lilac accent keeps classes out of 240° to 275° as well.

### Type

Atkinson Hyperlegible Next for all text, with ExtraBold for numbers and
headings. Atkinson Hyperlegible Mono for IDs and geometry. The scale is a minor
third (1.2) from a 15 px base: 12.5, 15, 18, 21.6, 26, 31 and 37 px.
Everything is left-aligned except the centred context summary that the current
layout already prescribes.

### Layout

The familiar three-pane work shell with the hierarchy tightened. The new
4 px touchline sits under the app bar on every work route, using the same
segments as the progress page. It is focusable and opens a popover with the
counts.

```
(a) Annotate, wide
┌──────────────────────────────────────────────────────────────────────┐
│ ▣ Labello   HULKs SPL 2026 ▾   Annotate  Review  Inspect   ◔ ●  ⚙  ☺ │ app bar
│████████████████▓▓▓▓▓▓▓▓▓▓▒▒▒▒▒▒▒▒░░░░░░//                            │ touchline 4px
├──────────┬───────────────────────────────────────────┬───────────────┤
│ Workflow │ [◧]      Objects 3 / 12            [◨]   │ Inspector     │
│          │          Box, Ball boxes                  │               │
│ Ball     │          ✓ Saved on this device           │ Object 3 Ball │
│  Objects●│ ┌───────────────────────────────────────┐ │  x 402 y 342  │
│  Overview│ │                                       │ │  w 56  h 56   │
│ Robot    │ │          camera frame                 │ │               │
│  Objects │ │       ┌Ball┐                          │ │ Objects       │
│ Pose     │ │       └────┘                          │ │  1 Ball   ✓   │
│  Objects │ │                                       │ │  2 Ball   ✓   │
│ ...      │ └───────────────────────────────────────┘ │  3 Ball   ●   │
├──────────┴───────────────────────────────────────────┴───────────────┤
│ Previous   Skip X                               [ Submit & next ␣ ]  │ decisions
└──────────────────────────────────────────────────────────────────────┘

(b) Dataset progress (Statistics overlay, dataset scope)
┌──────────────────────────────────────────────────────────────┐
│ 94 of 240 images fully labeled                                │
│ 58 images have one workflow left.                             │
│ ████████████████▓▓▓▓▓▓▓▓▓▓▒▒▒▒▒▒▒▒▒░░░░░//                     │
│ ■ Fully labeled 94  ▓ One left 58  ▒ Two left 51               │
│ ░ Three or more 31  // Outside full coverage 6                 │
│                                                                │
│ Workflow          Last workflow on  Needs labeling  Needs review│
│ Robot pose                      24              15            9 │
│ Ball boxes                      17              12            5 │
│ Robot boxes                     11               4            7 │
│ Goal post boxes                  6               6            0 │
│                                                                │
│ 72% of workflow assignments complete (690 of 954).             │
└──────────────────────────────────────────────────────────────┘
```

**Canvas.** A 2 px class stroke over a 4 px black halo, with a 10% class
fill. The current object gets a 3 px stroke, square white handles and a solid
class tag ("Ball"). Skeletons use the class colour, with filled circles for
visible points and hollow diamonds for occluded ones.

**Memorable element.** The touchline: completeness as a constant, quiet
presence along every screen, never a separate dashboard trip.

**Rejected as generic.** Slate-blue SaaS chrome with a teal accent and green
success ticks, the current egui look and the default for any dark dashboard.
Green as "done" is rejected here, since it is the image's colour.

## B. Perception

**Point of view.** The robot's own view of the world, borrowed from the
vision-debugging tools the team already uses on its robots. The chrome is
achromatic: sensor black, bezel greys and signal white. Every hue on screen
therefore means data. Classes use a colour-blind-safe set (Okabe–Ito,
without its bluish green), and each class also gets a glyph. Because the
grass rule removes green from every class, green is free to mean "complete".
Boxes have weighted corners, so a 12 px ball near the far goal still reads.

### Palette

| Token | Name | Hex | Role |
|---|---|---|---|
| `--bg` | Sensor black | `#000000` | Ground; true black, so the image is the brightest area |
| `--surface` | Housing | `#101113` | Bars and panels |
| `--rule` | Bezel | `#2A2C30` | Dividers; control borders `#6C717A`, 3.5:1 |
| `--fg` | Signal white | `#F3F4F6` | Text (19:1) and primary buttons, which are white with black text |
| `--muted` | Readout grey | `#9DA1A9` | Supporting text (7.3:1) |
| `--complete` | Locked green | `#3DDC84` | Complete, in chrome only |

**Classes and states.** Ball `#E69F00` ●, Robot `#56B4E9` ■, Goal post
`#F0E442` ▮, Robot pose `#CC79A7` ◆. The glyph is assigned automatically
from a fixed set of eight by class order, so there is no new schema field.
States: complete is a green square, awaiting review is a hollow violet
`#9B8CFF` square, conflict is a red `#FF4F4F` triangle, and saved is grey
text. Classes may not use green, red or the review violet.

### Type

Archivo, used across its width axis. Condensed widths (75 to 85) go to
toolbars, phone bars and dense lists. Normal width serves reading. Expanded
black (125) is for counts. Martian Mono covers coordinates and the live pixel
size on the canvas. The scale is a major third (1.25) from a 14 px base: 11.2,
14, 17.5, 21.9, 27.3, 34.2 and 42.7 px. Capitals appear only in the canvas
phase readout ("OBJECTS 3 / 12"), never as eyebrow labels.

### Layout

The canvas runs edge to edge. The chrome becomes slim bars ruled with
hairlines, not floating cards. The workflow and inspector panes collapse to
icon rails on wide screens, so the frame gets the most width of the three.

```
(a) Annotate, wide
┌──────────────────────────────────────────────────────────────────────┐
│ LABELLO  HULKs SPL 2026 ▾ │ ANNOTATE  REVIEW  INSPECT │ ● 94/240  ⚙ ☺│
├──┬────────────────────────────────────────────────────────────────┬──┤
│◧ │                 OBJECTS 3 / 12   Box, Ball boxes                │◨ │
│  ├────────────────────────────────────────────────────────────────┤  │
│● │  ┌                                                          ┐  │1●│
│■ │        ┆          ┆                                             │2●│
│▮ │   ┄┄┄┄┄●56×56┄┄┄┄┄┄┄┄┄┄┄                                       │3◉│
│◆ │        ┏━━    ━━┓                                             │4○│
│  │        ┃  ball  ┃         camera frame, edge to edge           │  │
│  │        ┗━━    ━━┛                                             │  │
│  │   ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄                                       │  │
│  │  └                                                          ┘  │  │
├──┴────────────────────────────────────────────────────────────────┴──┤
│ PREVIOUS   SKIP X                              [ SUBMIT & NEXT  ␣ ]  │
└──────────────────────────────────────────────────────────────────────┘
 Left rail: class glyph tabs (expand to the full workflow panel).
 Right rail: object index (expands to the inspector).

(b) Dataset progress
┌──────────────────────────────────────────────────────────────┐
│ 94 of 240 images fully labeled. 58 have one workflow left.    │
│                                                                │
│  94                                                            │
│ ████  58    51                                                 │
│ ████ ████  ████   31                                           │
│ ████ ████  ████  ████    6                                     │
│ ████ ████  ████  ████   ////                                   │
│ None  1 left 2 left 3 or more  Outside coverage                │
│                                                                │
│ Last workflow on                                               │
│ Robot pose       ███████████████▒▒▒▒▒▒▒▒▒                  24  │
│ Ball boxes       ████████████▒▒▒▒▒                         17  │
│ Robot boxes      ████▒▒▒▒▒▒▒                               11  │
│ Goal post boxes  ██████                                     6  │
│                  █ Needs labeling  ▒ Needs review              │
│ 72% of workflow assignments complete (690 of 954).             │
└──────────────────────────────────────────────────────────────┘
```

**Canvas.** A 1.25 px outline plus 3.5 px solid corner brackets, both haloed.
A glyph tag sits outside the top-left corner. The current object shows its
live size ("56×56") and dotted edge-extension guides out to the frame edge
while you drag, which helps align boxes with posts and lines. Suggestions stay
dashed with continuous corner dashes, so "solid L corner" always means saved
and "dashed" always means unconfirmed.

**Memorable element.** Target-lock boxes: weighted corners, class glyph,
live pixel size and edge guides.

**Rejected as generic.** Neon HUD clichés such as scanlines, glows, cyan on
navy and sci-fi display faces. Here the chrome is plain black and white, and
only data has colour.

## C. Contact sheet

**Point of view.** The dataset is a roll of film, and labeling develops it.
The chrome is a warm darkroom graphite with rounded, pencil-sized controls
for the iPad audience. Completeness is measured in luminance: a fully labeled
image is a bright frame, an untouched one stays dark. That works for
colour-blind users and can never collide with a class hue. In the Objects
pass, the current object is the only thing in colour. Its neighbours become
neutral outlines, and a soft scrim lowers the rest of the frame.

### Palette

| Token | Name | Hex | Role |
|---|---|---|---|
| `--bg` | Darkroom | `#1B1815` | Ground; warm graphite |
| `--surface` | Tray | `#27231F` | Bars, panels |
| `--rule` | Easel | `#40392F` | Dividers; control borders `#8B7E6E`, 3.4:1 |
| `--fg` | Print white | `#F5EFE6` | Text (15.5:1) and "fully labeled" |
| `--muted` | Fixer grey | `#B5AA9C` | Supporting text (6.8:1 on surface) |
| `--accent` | Safelight | `#FFB224` | Primary action only; dark text on it at 9.7:1 |

**Classes and states.** Ball `#6FC3FF`, Robot `#FF6BCB`, Goal post
`#EDE35A`, Robot pose `#AE92FF`. States use luminance and form rather than hue:
fully labeled is a solid print-white frame, one workflow left is mid grey, and
needing review is a hollow white frame. Two or more left are darker greys,
and outside coverage is hatched. Conflict `#FF5E57` is the only state hue.
Classes may not use red or the safelight amber band.

### Type

Funnel Display for counts and headings, with tight tracking on large numerals.
Funnel Sans for reading, and Fragment Mono for IDs. The scale is a perfect
fourth (1.333) from a 16 px base: 12, 16, 21.3, 28.4, 37.9 and 50.5 px. It is
the most generous of the three, aimed at tablets held at arm's length.

### Layout

The work shell gains a film strip under the canvas. It shows the objects of
the current image as frames: saved ones bright, the current one in its class
colour, and the rest dark. It shows only the current item's own objects and
never previews unclaimed work. The progress view is the contact sheet itself,
and selecting a frame opens Inspect filtered to that image.

```
(a) Annotate, tablet landscape
┌────────────────────────────────────────────────────────────────┐
│ (☰)  HULKs SPL 2026 ▾                    ◔  ●  (☺)            │
├────────────────────────────────────────────────────────────────┤
│ (◧)            Objects 3 / 12  Box, Ball boxes            (◨) │
│                ✓ Saved on this device                          │
│ ┌────────────────────────────────────────────────────────────┐ │
│ │░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░│ │
│ │░░ ┌──┐ ░░░░░░░░░░░░░░░░░░ ◯───◯ ░░░░░░░░░░░░░░░░░░░░░░░░░│ │  scrim except
│ │░░ │  │ (neutral outlines) │ ball│ (class colour, round     │ │  the current
│ │░░ └──┘ ░░░░░░░░░░░░░░░░░░ ◯───◯  pencil handles) ░░░░░░░░│ │  object
│ └────────────────────────────────────────────────────────────┘ │
│ [■][■][◉][ ][ ][ ][ ][ ][ ][ ][ ][ ]   film strip of objects   │
│ (Previous) (Skip X)                       (( Submit & next ␣ ))│
└────────────────────────────────────────────────────────────────┘

(b) Dataset progress
┌──────────────────────────────────────────────────────────────┐
│ 94 / 240                                                       │
│ images fully labeled. 58 have one workflow left.               │
│ ■■□■▪■■▫■■▪■■■□■▪▪■■   20 × 12 frames, one per image;          │
│ ■▪■■■▫■■▪■■□■■▪■■■■▪   at 100k images, one frame per bucket    │
│ ▪▪■▫▪■□▪■▪▪■//▪■▫▪▪■                                           │
│ ...                                                            │
│ ■ Fully labeled 94  ▪ One left, labeling 37  □ One left, review 21
│ ▫ Two left 51  · Three or more 31  // Outside coverage 6       │
│                                                                │
│ Last workflow on   Images  Labeling  Review                    │
│ Robot pose             24        15       9                    │
│ ...                                                            │
└──────────────────────────────────────────────────────────────┘
```

**Canvas.** The current object gets a 3.25 px class stroke and large round
corner handles (15 px drawn, 44 px hit target) with pill-shaped edge handles
sized for Apple Pencil. Neighbours are drawn in 1.5 px print white with halo.
In Overview and in Review, every object returns to its class colour and the
scrim is removed.

**Memorable element.** The contact sheet: completeness you can see image by
image, which doubles as a way into Inspect.

**Rejected as generic.** A donut chart with a percentage in the middle, and
traffic-light progress bars.

## Plan review against the brief

The first drafts were checked against "what would any dark annotation tool
look like". These parts were revised:

- **A's accent.** The first draft kept the brand teal `#2DD4BF`. At 172° it
  sits in the grass band that A's own rule forbids, and it is the current
  egui look. It became lilac, the analogous hue to the plum chrome. The logo
  can keep teal as a brand mark.
- **A's "complete" colour.** Green ticks were the reflex. A's rule makes green
  the image's colour only, so complete became chalk-white, a solid filled dot.
- **B's chrome.** The first draft was a cyan-on-navy HUD with glows, the
  standard sci-fi dashboard. It became achromatic black and white, which also
  frees every hue for data.
- **C's review state.** It was amber at first, which collided with the
  safelight action colour and with yellow classes. It became a hollow frame,
  so C's states stay in luminance and form.
- **A fourth direction was dropped.** A "match scoreboard" direction (stadium
  numerals, jersey colours) was the generic sports template, and jersey
  colours include green.
- **Monospace** was limited everywhere to IDs and geometry, per the existing
  guideline, instead of every small label.

## Comparison and recommendation

| | A. Touchline | B. Perception | C. Contact sheet |
|---|---|---|---|
| Feel | Calm, legible, quiet | Precise, technical, high contrast | Warm, tactile, tablet-first |
| Canvas strategy | Hue exclusion with halo; all classes in colour | Colour-blind-safe hues plus glyphs; weighted corners | Spotlight: only the current object in colour |
| Completeness | Touchline on every screen plus a table | Staircase histogram plus last-blocker bars | Per-image contact sheet |
| Fit to current guidelines | Closest; mostly a re-skin of the three-pane contract | Rails need a layout amendment; corner brackets must coexist with the dashed-corner rule | Scrim and film strip are new patterns; round pills cost width on phones |
| Main risk | Plum may read as "purple theme"; least distinctive canvas | Pure black with white buttons glares over long sessions; condensed type at 11 px | Scrim may hide missed objects; must stay off in Overview and Review |

**Recommendation: A as the base, with two borrowings.**

- From **B**, take the **class glyphs**. Shape redundancy for colour-blind
  annotators is cheap and auto-assigned. Also take the **live pixel size** on
  the current object. Leave out the rails and the pure-black chrome.
- From **C**, take the **contact sheet as the visual on the dataset progress
  page** (with A's table beside it), as an entry point into Inspect. Leave
  out the spotlight scrim until it is tested with annotators.

A best serves the stated primary job. The image stays the only green and the
most saturated thing on screen. Its typeface was chosen for exactly this
reading load. The touchline makes completeness visible from every work screen
without a separate page. It also needs the fewest amendments to
`docs/ui-design-guidelines.md`, which keeps the parity-first rewrite (F1) on
track.

## Open items for phase 2

- Decide the direction, or a blend, and which borrowings to take.
- Class colour validator ranges: grass band, conflict red, accent band. Decide
  whether existing dataset colours that fall inside them are migrated or only
  warned about.
- Contrast evidence for the chosen class set on real HULKs frames under
  different lighting, not only on the synthetic stand-in.
- Phone layouts of the chosen direction at 320 × 568, 390 × 844 and 200%
  zoom, per the responsive matrix.
