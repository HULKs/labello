---
name: labello-publish-pr
description: Publish or update a Labello PR, or take an existing draft through the CI-gated review handoff.
---

# Publish a scoped change

Use the [requested endpoint](../../../docs/verification.md#workflow-scope).
A standalone PR needs no issue. Check the target, upstream and existing PR
before pushing. Reuse an existing PR and preserve its ready state unless
authorized to change it.

For an existing draft, reuse verified evidence if the base and head still match.

## Prepare a new revision

Fetch the actual target, including the parent of a stack. Record its SHA.
Inspect the full diff and commits against that base. Isolate the intended
scope on a `<type>/<description>` branch without disturbing unrelated work.

Commit any scoped edits before the final `./scripts/verify.sh changed <base>`
run so the clean checkout gets a verification receipt. Complete the selected
manual checks. For corrections, follow the [receipt rules](../../../docs/verification.md#rechecking-a-correction).
Recheck the target before pushing. If it moved, verify against the new base.

Use [evidence collect, validate and render](../../../docs/verification.md#local-evidence-record)
to prepare the [PR template](../../../.github/pull_request_template.md).
Check accuracy and redaction. Include [reviewer-accessible captures](../../../docs/verification.md#visual-evidence-in-pull-requests)
for visual changes at publication and verify the links remotely.

## Complete the requested handoff

- **Open a PR.** Publish a draft marked **Awaiting CI**, confirm the remote
  base, head and draft state, then finish unless further work was requested.
- **Independent acceptance requested.** Start [independent review](../labello-verify-change/SKILL.md)
  when the draft and evidence are available, alongside CI.
- **Wait for CI or ready a draft.** Check hosted `Testing` on the current
  head. Follow the [CI failure procedure](../../../docs/verification.md#ci-failures).
  Fix in-scope failures when responsible for implementation. Otherwise report
  the failed job and run link to the owner.

After green CI, mark the draft ready only for a requested review handoff.
For [authorized metadata updates](../../../docs/verification.md#artifact-safety-and-review-gates),
assign the PR author to the PR and linked issue where applicable and move
existing project items to `In review`. Preserve reviewer requests.
Read back the PR and changed metadata. Report the URL, head SHA, CI result
for that head, draft status and any incomplete updates.
