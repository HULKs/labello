---
name: labello-frontend-design
description: Design, implement, or critique Labello web screens and interactions within Touchline. Use for layout, annotation tools, responsive states, and visual changes in apps/labello-web.
license: Apache-2.0; see LICENSE.txt
---

# Labello frontend design

Adapted from Anthropic's [frontend-design skill](https://github.com/anthropics/skills/blob/41bbe19d1a1a7eaab5e7bb9050a417e5c6cffc8f/skills/frontend-design/SKILL.md)
for Labello's Touchline web client. Retain the [Apache license](LICENSE.txt).

## Choose the reference

Build new UI in `apps/labello-web`. Follow its [README](../../../apps/labello-web/README.md)
and the [Touchline design system](../../../docs/archive/plans/frontend-rewrite/design/design-system.md).
Read the matching [screen mockup](../../../docs/archive/plans/frontend-rewrite/design/screens/index.html)
alongside the package brief and [rewrite decisions](../../../docs/archive/plans/frontend-rewrite/decisions.md).
Use the mockup for composition and the actual route and capability manifest for available behavior.

Touchline fixes the visual identity. Apply aesthetic exploration from the generic
`frontend-design` skill only within Touchline. Introduce a new palette, font or
theme only when the brief requests it.
[UI design guidelines](../../../docs/ui-design-guidelines.md) are the acceptance
criteria and [UI implementation](../../../docs/ui-ownership.md) maps the owners.

## Compose the interaction

- Give the canvas and the current decision visual priority. Establish hierarchy
  through placement, type and spacing before adding a card or border. Choose
  density by how much context the person needs to make that decision.
- Keep primary decisions reachable in compact layouts. Move secondary commands
  into More. Check long labels, drawers and open menus at the smallest size.
- Apply U1 to each administrative operation. Use one configuration panel with
  live validation, autofilled or suggested values, and one action button.
  Show counts, warnings and lossy consequences inline. Keep preflight, plan,
  capture and publication internal. Never expose them as steps.
- Define loading, empty, error, stale and disabled states. Say what happened
  and which action is available next. Use verbs and the product vocabulary
  from the [glossary](../../../docs/glossary.md) in `src/lib/strings/en.ts`.
- Use motion only to explain state changes. Respect reduced motion and keep
  pointer-driven geometry, zoom and fit immediate.

## Use the web owners

Paths below are relative to `apps/labello-web`.

- Compose Svelte 5 components from the shared shadcn-svelte/Bits UI controls.
  Use Tailwind v4 utilities backed by semantic tokens in `src/app.css`.
- Read class colors and glyphs from the shared renderer palette in
  `src/lib/design/palette.ts`. Follow A5 for compliant defaults in class
  order. Keep a chip and its corresponding mark identifiable without color.
- Define every action in `src/lib/actions/catalog.ts` and route activation
  through `ActionRegistry.activate` in `src/lib/actions/registry.svelte.ts`.
  Buttons, More, search and shortcuts share availability, labels and bindings.
- Resolve tools through `src/lib/canvas/editors/registry.ts` by kind and
  payload revision. Keep viewport navigation with the viewport, draft geometry
  with the editor and server commands with the workspace. An unsupported kind
  stays read-only.

## Verify the affected route

Use Vitest for logic and component states. Exercise the production route in
Playwright Chromium for flows, keyboard-only operation and focus restoration.
Check accessible names, roles, disabled reasons and visible focus. Exercise
desktop, iPad, phone, 200% zoom, 320×568 and 320×320 as in the web README.
Check reachability and horizontal overflow with the relevant panels open.

For visual changes capture the affected states in Chromium and follow the
[PR evidence rules](../../../docs/verification.md#visual-evidence-in-pull-requests)
for comparisons, captions, revision, redaction and reviewer-accessible links.

For an existing Inspect, Annotate or Review scenario, use the
[visual evidence runner](../../../apps/labello-web/README.md#visual-evidence)
to compare clean revisions. Check that the captures show the changed state
and add any missing views or interactions before publication.
