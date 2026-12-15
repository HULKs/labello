# Assignment

Labello assigns work per enabled task. Availability and prepared queue results
are advisory; the storage claim transaction repeats the same eligibility checks
before creating an assignment.

Annotation requires annotator authority; review requires reviewer authority.
Mutations bind the exact image, task, actor, assignment kind, and live lease.
Claim retries and successful assignment-backed writes renew the 30-minute lease.
Prepared queues default to two future assignments in addition to current work.
Dataset administrators configure their target size. Availability is advisory;
prefetch claims account for outstanding assignments before reserving more work.

When a client supplies its next reservation with a confirmation, storage can
display a different Overview if confirming it would finish an entire image.
This applies within the selected task, role and pass to final annotation without
review and to review approval. A reservation that already meets that condition
or carries a pending draft keeps its place. Forward history takes precedence.

The terminal Overview may already be reserved by this tab or newly available.
Storage checks eligibility again, including review independence and live lease
ownership. A fresh claim opens and displays together. Only the displayed lease
leaves the prepared queue, so the remaining reservations keep their order and
the queue stays bounded. A confirmation retry never advances twice.
On the oldest-first turn the prepared head keeps its place. The next fresh
lease still goes through normal oldest-first selection. A takeover received
before the display response prevents the browser from installing that stale
lease and triggers a new read of current ownership.

For controls and the user sequence, see [annotation and review](annotation.md).

## Objects and Overview

Each task has an Objects queue and an Overview queue where applicable. A queue
item is one object, including a whole skeleton, or one image respectively.
The item lease captures its task definition, source identity and exact review
version. Different objects on an image may have different owners; Overview
excludes simultaneous object leases for that task.

Annotation prepares existing annotations, migration targets and managed prelabels
before assigning work. Images with no focusable sources use Overview directly.
The selector omits Objects when the workflow has no prepared objects. Pending
model generation blocks unused work until it finishes or an administrator changes
the managed configuration. Empty model results allow normal image annotation.

Confirming an object completes that item immediately and leaves the image's
Overview outstanding. Skipped and partial objects still block Overview. Completing
annotation Overview submits an approval task for review, or completes a task with
review workflow `none`. Review Objects includes annotations added during annotation
Overview. Review Overview waits for every current object decision and completes
the task. Existing completed tasks are not reopened to impose new passes.

## Review eligibility and corrections

Objects review excludes the object's final author. Earlier partial contributors
may review it. Overview review excludes anyone who annotated, corrected, or
recorded a review decision anywhere on the image, across tasks. Merely displaying
or prefetching work does not count as a contribution. A reviewer who saves a
substantive correction draft can finish the same independent Overview assignment
while that draft is their only contribution to the image. This includes taking
over their displayed pre-workspace assignment in a browser tab. The replacement
lease fences out the old client. Resetting the draft does not restore eligibility
for new assignments.

History can revisit the same reviewer's independently approved Overview despite
that approval adding them as a contributor. The original visit must have been
displayed in the current submission round. Both Previous from a displayed item
and Previous from an empty queue recheck this rule. After a return to review,
an earlier approval gives no preference. A contributor must wait until there
is no independent work and the new lease must record the self-review exception.
An Overview must still cover the same object versions, even when a correction
left no pending Objects. Both Previous operations reject changed targets before
renewing a visit or replacing a newer reservation. Ordinary ownership,
history-window, current-target and intervening-worker checks still apply.
This preserves the original independent review classification through
display, draft saves and correction or submission. It does not grant independence to new reviews or to a
history visit originally admitted through the self-review fallback.

A reviewer may receive otherwise excluded work only when no independent review
item is available in any accessible dataset review queue. Storage checks this
under dataset admission at claim, display, mutation and history reacquisition.
If independent work becomes available, acquisition skips held fallback items.
An unseen fallback still counts toward the prefetch limit until released or
expired. If more fallbacks are displaced than the queue can hold, acquisition
releases the excess unseen reservations. If a new contribution disqualifies
an independent reviewer before display, acquisition releases that unseen
claim and checks eligibility afresh. These checks preserve displayed visits
and saved drafts. The reviewer can open independent work in the foreground
even when the prefetch queue is full.

The picker and the dataset-wide independence check both account for leases
that acquisition will replace. This includes the reviewer's own lease after
a task definition changes. Acquisition also retires that reviewer's unseen
reservations for targets that changed, including an obsolete history opening
that blocks the other pass. The replacement must qualify as a new claim.
Consequently, a task rename cannot hide independent work and unlock
self-review on another task. Reads leave the reservation and event log
intact. Other reviewers still see the item as claimed, and it contributes
no unreserved queue yield until released.

For the pending Overview limit, an image still occupies a slot if any
Object in that pass has been displayed, even after release. Otherwise
the picker and the independence check count reservations that would
remain after acquisition. They ignore only the requesting user's unseen
reservations that acquisition would replace. One other live reservation
on the image keeps it counted.

The assignment records the exception durably. Its decision is final and satisfies
completion; it does not create a later independent-review obligation.

Approve confirms the current unchanged item. A correction must change geometry,
add/remove an annotation, or change a migration disposition. Comment-only and
unchanged corrections cannot reject work. Objects corrections submit immediately
without entering Overview. Overview edits missing objects in place.

Corrections preserve approvals for unchanged objects. Added objects require an
Objects review, then Overview. Editing an existing object requires another
Overview, without an additional Objects pass solely for that edit. The correction
receipt binds the exact corrected versions. Canonical migration geometry retains
its guide/group identity; discovered skeletons retain their companion boxes.

The correction transaction checks ownership, captured definition, current versions
and review eligibility, simulates the entire batch, then atomically publishes
geometry, attribution, decision and receipt. Exact retries are idempotent. Changed
retries, stale versions and lost leases append nothing. Historical whole-image
review and revision records remain replayable with their original meaning.

## Previous, Skip and partial work

Previous follows displayed items within a task, assignment kind and variant.
`workflowQueue.historyDepth` defaults to 5 and accepts 0 through 100. The server
keeps the current visit plus that many earlier visits. Returning from C to B to A
preserves forward reservations. Advancing returns through B and C. If the
approval reply is lost after B opens, the same tab can retry the operation
and reacquire B while its lease and review eligibility remain valid. Reopening
keeps the original order and reward. The history index is derived from
events and rebuilt after restart.

Skip saves unfinished work before releasing its lease. Claims prefer other
eligible items before returning the skipped one. Object drafts persist partial
keypoints without confirming the skeleton. Overview additions and reviewer edits
are durable proposals, separate from committed annotations and review decisions.
Another eligible worker can resume them. Drafts use exact item scope, geometry
validation and compare-and-swap event sequences. Only explicit valid confirmation
finishes the item and earns its applicable reward.

Leaving a workflow releases its current, prepared and retained history leases,
while preserving saved work and visit history. Browser loss uses ordinary lease
expiry. Returning to released or expired history rechecks owner, current version,
role, definition and review eligibility. Changed or reassigned history is rejected;
a failed opening preserves the current workspace.

Existing pre-queue assignments continue through their legacy transaction rules.
Their historical completion and scores are preserved. They do not acquire new
fallback-exception metadata retroactively.

## Completion balance

A valid resume or retry takes precedence over a fresh claim. A worker keeps
their displayed item. New claims stay in the selected task, pass and role.
All roles rank the same full-coverage images using enabled workflows and
completion evidence. A lease is a sign of activity, never completion.

1. Prefer an Overview that can finish the entire image. Within full coverage,
   leave blocked images and work that would use an indispensable Overview
   reviewer for later when another choice exists.
2. Prefer the leading 32 unblocked images. Order them by fewest remaining
   workflows, estimated reviewer capacity, then lowest combined effort. Count
   pending Objects and one Overview per remaining workflow. For annotation
   requiring approval, estimate another pass over those items. Prefer active
   images on ties, then the oldest outstanding task update (dataset creation
   for untouched tasks), item priority and image ID.
3. On every 32nd new lease, use the oldest outstanding update first within
   full coverage. The cadence is process-local. Displays and retries do not
   advance it. Claims outside the leading set remain available. Excluded
   coverage comes last.

Review capacity uses current grants and contributions. Each remaining approval
workflow needs a different noncontributor for Overview. Reviewers who handle
Objects become contributors, so they cannot also cover those Overviews.
If only one reviewer can be spared, that person must be eligible for every
pending Object. Capacity estimates whether work can finish. It does not
reserve reviewers or decide access. The ordinary independence and fallback
checks still apply.

Annotation and review have separate rankings. Suggestions and the
[focus score](scoring.md) sample the first eight distinct unreserved images
in claim order **per pass**. Each contributes `1 / 4^(d-1)` for `d` remaining
workflows, divided by its remaining items in the current role. Annotation
requiring approval contributes half as much. A nonterminal image outside
the leading set, or one that would use an indispensable Overview reviewer, has
half weight. Blocked images and those outside full coverage have zero weight.
The sample excludes live leases on the same workflow and image. Different
workers can still hold independent objects.

At a confirmation boundary, Labello compares alternatives with the selected
pass once the worker has confirmed enough assignments in that pass. The other
pass of the same workflow takes priority if its yield exceeds 1.25 times the
selected pass's yield. Otherwise, a pass in a different workflow must exceed
1.5 times that yield. Equality at either threshold does not qualify.

**Confirmed assignments before suggesting a switch** defaults to 8 and accepts
1 through 32. Each confirmed object or Overview counts once. Skips and retries
add nothing. Switching passes or workflows, or choosing **Stay here**, starts
a new count. A delayed or retried **Stay here** applies only to the original
suggestion. Later confirmations still count toward the next one.
The authenticated session keeps separate counts by workspace,
dataset and role. Leaving, losing the displayed lease through release,
takeover, expiry or revocation, or reaching the idle lease deadline clears
that focus.

When the selected pass runs out, Labello immediately offers the other pass
of the same workflow if it has unreserved work, then considers other workflows.
The suggestion names the pass and explains its priority. Counts stay in the
workflow panel. **Continue with other workflows** opts into opening the suggestion
automatically only when the pass is empty. A suggestion never interrupts a
displayed assignment. Manual switching and eligible review history remain available.

The legacy `imbalance` window is readable for rollback. Neither field gates
foreground claims, prefetch, review independence or availability.

An optional `workflowQueue.maxPendingOverviews` limits distinct images whose
Objects work has begun and still needs Overview. It reserves capacity for active
objects on new images and counts each image once. Further objects on an already
started image remain eligible, so a crowded image cannot deadlock its own Overview.
The default is no cap.

## Runtime consistency

Claims revalidate eligibility under the image lock. Event publication invalidates
cached opportunities. Cached results expire at the earliest live lease deadline.

For images without active assignments, the repository shares annotation
preparation, pass and ranking inputs across workers. An event discards that
image's row. A change to scheduling inputs such as task order, roles, model
configuration or visibility causes the next scan to rebuild affected rows.
Removing an image drops its row from the catalog.

The workflow picker checks pass availability without ranking suggestions.
It can reuse a ranked response for the same worker and generation. A picker
response cannot supply rankings. Both respect grant changes and lease expiry.

Each ranked scan applies the current worker's review obligations, the Overview
cap, the team priority order and the oldest-first turn before choosing the
eight-image sample for each pass. The counts cover all eligible images.
Images with active assignments use the full lease checks. Review eligibility
and historical focus scoring bypass the shared annotation rows.

## Return completed work from Inspect

Any dataset member may inspect indexed images without claiming an assignment.
Reviewers and dataset administrators may explicitly select completed workflows
and return them to review with a required reason. This action is independent of
Previous assignment and does not revise or supersede old decisions.

Only enabled approval workflows without a live assignment are eligible. The
server checks the exact image sequence and all selected workflows together under
the image lock, after acquiring the configuration read guard. A conflict changes
nothing. Successful return creates a new submission round, clears the selected
task outcomes, preserves geometry and audit history, and invalidates completion,
availability and statistics projections through the existing transaction.

Normal review claims can then select this work, including for the previous
reviewer. Every current object and the full-image target require fresh decisions.
Migration work retains its current confirmation and must pass the existing
migration terminal-state checks. Tasks without approval review and unfinished,
disabled or actively assigned work cannot be returned through this action.

## Migration companions

An active manual-migration annotation assignment authorizes a compound
skeleton/box mutation only for that migration's configured guide task and class.
Dataset configuration and role publication is serialized with migration commands,
including add, edit, delete, explicit reconciliation and administrator repair.
A command holds a configuration read guard from metadata capture through commit,
then the same image lock guards both objects. A competing active guide-task
assignment rejects the mutation; it is not implicitly cancelled or stolen.
The box task enters `NeedsCorrection`, clears its previous final outcome and
retains prior review records as history. Normal box-task claims, corrections,
review policy and completion projections then apply.

The frozen imported migration target count does not grow when a companion is
created. Migration review defaults to canonical dispositions, discovered skeletons
in stable annotation-ID order, and then full-image confirmation. Exact current
items may be approved in any order, including after an earlier locally retained
correction. Overview requires current object receipts, which may belong to different
reviewers. Each discovery
decision binds the current exact skeleton version. A box review cannot approve
its skeleton, and migration approval cannot approve its box.

## Direct canonical revisit

This describes legacy image assignments. Queue assignments revisit a canonical
object through Previous and validate its exact item lease.

Direct canonical revisit records a `ManualSelection` dependency for a valid guide,
including a previously annotated or excluded target. That selected target remains
the durable cursor while another target acquires a dependency. Its successful
save/exclusion clears only its own marker; the next cursor resolves remaining
pending/dependent work, then full-image confirmation. Guide/disposition versions
and assignment ownership are revalidated before mutation. A changed selected guide
replaces its selection with the applicable correction dependency and stale writes
are rejected. Existing global correction-pass records retain their audit history. The latest
pass for the current assignment owns outstanding decisions and the completion
gate; earlier passes do not reopen when later edits change an annotation.

## Historical missing-object evidence

Active review no longer creates location markers. A missing object is corrected
by creating its annotation. Existing marker events, revision records and evidence
remain replayable, available in snapshots/offline data, and visible as read-only
history. Historical records never become annotations implicitly.

The tab-scoped work API exposes the same annotation and review queues to each
workspace. A sibling workspace can inspect the claim read-only. Explicit
takeover changes its generation and fences requests already queued by the former
writer. Leaving releases that workspace's reservations. Display history remains
shared by actor across tabs. Redisplay retains the displayed lease even when a
sibling has moved its visit outside the history window. Retrying a prefetch with
the same exclusions returns its still-eligible unseen reservation, even after
intervening prefetches within the [eight-digest retry window](persistence.md#workspace-lease-bindings). To reserve
another item, include the assignments already received in the exclusions. See [tab-scoped work](api.md#tab-scoped-work).

The bundled annotation workspace receives its source geometry, draft, visit
cursor and available actions from storage on both acquire and display.
Previous and forward follow the displayed assignment's original visit.
A navigation receipt identifies the destination lease, including its generation.
Display that lease before editing a newly reopened visit. Skip saves the supplied
partial work and releases the current lease atomically. A subsequent acquire in the same workspace
prefers another eligible item, or returns the skipped item if it is the only one.
Displays in another tab preserve this preference.
A migration Overview at the full-image phase uses the migration submission transaction.
An unchanged migration Overview reopened through history can be confirmed again.
Storage checks the original migration digests and appends one visit receipt.
The original submission, migration confirmation and contribution credit persist.

Review visits carry the source geometry and version, proposed geometry, change
list, disposition versions, decision, and inspection feedback. A self-review
exception stays associated with its captured visit. Review commands recheck
eligibility under the admission lock before accepting a decision. An active
legacy review pass blocks workspace acquisition on its image and task until
that pass is migrated or resolved.
