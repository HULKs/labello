---
name: labello-new-issue
description: Draft or file a GitHub issue in HULKs/labello from a reported problem or proposal.
---

# Turn a concern into an issue

A draft or request for review ends with proposed text. An explicit request
to file authorizes creation directly unless the user asks to approve the
draft first. Honor any outstanding approval step. Keep implementation separate.

Search open and closed issues. For a duplicate, return the existing link
and explain the match. A regression after closure may warrant a new issue.

Establish current behavior from relevant code, tests or a focused reproduction.
Separate observations from hypotheses. Give the issue a searchable title,
the problem and impact, the desired outcome and testable acceptance criteria.
Include reproduction steps, exclusions or implementation context where useful.

## Triage

Suggest a type label, relevant `area:` and `workflow:` labels and any
material cross-cutting labels. Include triage details in drafts.
Default to `Backlog` in the HULKs Labello project.
Use the organization's Priority options. Reserve Urgent for immediate
security, data loss or production risks, High for blocked core workflows,
Medium for meaningful changes with workarounds and Low for polish.

## Filing

Before filing, confirm access to the repository, project and requested fields.
Resolve the project by title, verify labels and check Priority options via
`GET /orgs/HULKs/issue-fields`. Creating a missing label requires explicit
permission. Use approved text and metadata when supplied.

Create once, add to the project and set Status. Set Priority through the
organization issue field values API. Leave backlog issues unassigned.

Read back the issue and metadata. Repair partial writes on the existing
issue. Return its link, applied values and any unresolved gaps.
