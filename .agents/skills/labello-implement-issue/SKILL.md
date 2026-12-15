---
name: labello-implement-issue
description: Implement an existing HULKs/labello issue through the requested handoff.
---

# Implement a filed issue

Use the issue, material comments and current contracts to establish the
expected behavior and exclusions. Respect the user's [requested endpoint](../../../docs/verification.md#workflow-scope).
Work on the assigned base and a scoped `<type>/<description>` branch.

For authorized project updates, record the original metadata and move the
existing item to `In progress` before editing. On cancellation, restore
the metadata you changed, keep any PR opened by this workflow in draft and
report the actual remote state.

Resolve each acceptance criterion with evidence from the affected production
path. For a defect, show how the regression test distinguishes the fix from
the original behavior. Use [Touchline guidance](../labello-frontend-design/SKILL.md)
for UI changes.

For publication, follow the [PR workflow](../labello-publish-pr/SKILL.md).
End-to-end implementation includes in-scope CI fixes and the authorized
Ready for review handoff. Keep the issue in progress until CI succeeds.
If independent acceptance is requested,
supply the reviewer with the original requirements, evidence and pinned
revisions when the draft opens.
