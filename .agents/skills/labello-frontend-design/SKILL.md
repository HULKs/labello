---
name: labello-frontend-design
description: Design, implement or critique Labello web layouts and interactions within Touchline.
license: Apache-2.0; see LICENSE.txt
---

# Design for annotation work

Start with the current screen and the decision the user needs to make.
The [UI guidelines](../../../docs/ui-design-guidelines.md) define Touchline
and its acceptance criteria. Use [UI ownership](../../../docs/ui-ownership.md)
to find existing components and behavior. Consult archived mockups only for
historical design context or an explicit comparison.

Give the image and primary decision priority. Keep the decision reachable
with drawers open, long labels and little vertical space. Use spacing and
type to establish hierarchy. Keep canvas feedback immediate. Pair class
colors with glyphs and preserve mark visibility across themes.

For administration, offer one configuration panel with live validation,
suggested values and one action. Surface counts, warnings and losses inline.
Keep internal planning and publication steps behind that action.

For a critique, explain where the interaction breaks down and recommend
changes. For implementation, reuse semantic tokens, shared controls and
the [action registry](../../../apps/labello-web/README.md#design-system-and-action-catalog).
Use the renderer palette for marks and chips and the editor registry for
geometry tools. Keep unsupported kinds read-only.

Verify changed interactions on the production route using the
[viewport, keyboard and accessibility checks](../../../docs/ui-design-guidelines.md#verification).
For visual PRs, use the [capture runner](../../../apps/labello-web/README.md#visual-evidence)
where it covers the affected states.

Adapted from [Anthropic's frontend-design](https://github.com/anthropics/skills/blob/41bbe19d1a1a7eaab5e7bb9050a417e5c6cffc8f/skills/frontend-design/SKILL.md)
under the [Apache License 2.0](LICENSE.txt).
