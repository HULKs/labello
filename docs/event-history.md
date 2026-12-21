# Event history and compatibility

Datasets write schema version 3 until the operator activates version 4. These rules preserve historical replay,
server-owned commands, and exact retries. Read [persistence](persistence.md) for
the shared transaction and recovery rules and [assignment](assignment.md) for
current workflow behavior.

Offline bundles and mutations below are historical formats. Labello still reads their
schemas during migration, but has no offline synchronization.

## Discovered migration companions

Schema version 3 represents a discovered skeleton/box relationship with
`migration_companion_linked` events. The replayed `migrationCompanions` map is
keyed by the stable skeleton annotation ID and records both task IDs, class ID,
box ID, skeleton version and derived box version. The box revision source is
`migration_skeleton` with the exact source annotation ID and version. Neither
annotation receives an imported object group, and the frozen canonical target
set is never extended or reassigned.

Creation, automatic edits, withdrawal and explicit reconciliation use the
existing lock/reload/validate/simulate/append/replay transaction. A pair is
published in one event append; a failure does not publish a partial pair.
Deterministic command and companion IDs make retries durable across restart.
A linked box that is independently edited or reviewed cannot be overwritten by
an automatic skeleton update. Explicit reconciliation checks both current
versions and records a new box version and link event. Prior versions, deleted
versions and review history remain replayable. Each repaired object's link is
the durable progress record; unresolved objects remain unchanged and can be
retried independently after their conflict is resolved.

Companion edits invalidate migration confirmation and terminal task state.
Confirmation digests bind current discovered skeleton and companion versions.
Histories without companions retain their existing digest encoding. Legacy
version-2 and version-3 events remain readable; version-2 wire output rejects
new companion provenance instead of silently discarding it. Old state caches
without the additive map decode with an empty map and rebuild from events.
Snapshot states, event logs, generated schemas and offline bundles retain these
links. Offline mutations cannot forge companion events or derivation provenance.

## Direct revisit selection

The existing v3 `ManualSelection` migration dependency also records direct revisit
of a resolved canonical target. Replay prioritizes that selection until its exact
save/exclusion clears the marker, then derives the cursor from remaining work.
This adds no persisted field or event type. Older correction-required revisit
markers and historical global-pass events retain their original meanings. Revisit
and save retries reuse the committed command identity and return current replayed
state without duplicating markers or annotation versions.

## Historical correction pass recovery

The current UI creates no global correction passes. Existing pass-start and
pass-item events still decode and replay without rewriting their audit history.
An assignment resumes its latest persisted pass, ordered by `started_at`, using
the existing exact task and assignment selection. Outstanding items require a
current guide/disposition decision through normal keep, edit or exclude commands.
Restarting the server or client preserves this work.

Submission requires the latest assignment pass to be complete. Earlier passes
retain decisions about the revisions that existed when those events were
recorded; later annotation edits do not make those historical passes new work.
The ordinary current-resolution, dependency, assignment-ownership and confirmation
digest checks still apply. A stale current guide or incomplete latest pass cannot
be bypassed by an older completed pass. No event shape or persisted schema changes.

## Review rounds and decision revisions

Review rounds bind to the authoritative submission event ID and sequence.
Ordinary submission, imported submitted initialization, and imported-task reopen
use the same round owner. A replacement decision that returns a task to
`Submitted` does not create a submission round. Historical review rows remain
immutable; effective projections filter by round and explicit superseded IDs.

Version 3 adds `ReviewAssignmentOpened`, `ReviewAssignmentFinished`, and
`ReviewRevisionCommitted`. Opening captures the current task definition, exact
targets and fingerprint, round, source assignment, and complete supersession
set. Finishing records the terminal transaction boundary by event sequence,
without treating equal timestamps as one transaction. Commit stores replacement
records, explicit superseded IDs, task state, and completed fresh assignment in
one replayable event. Replay validates the captured targets and supersession
set and simulates replacements before mutating state.

These events use the existing atomic event-log append transaction. A process
stop after event publication recovers the same outcome by replay. Derived state
stores the round mapping, contexts, terminal boundaries, and committed requests
for exact retries. Missing fields in older version-3 caches trigger rebuilding;
old version-2 and version-3 event histories remain readable. New review events
cannot be encoded as version 2. Snapshots, generated schemas, and offline bundle
states include the new data; offline clients cannot author these server events.
The persisted schema remains version 3.

A process-local dataset configuration read/write lock prevents configuration
publication racing review-context capture or revision commit. Per-image locks
still guard event validation, exclusive revision ownership, and publication.
A live revision excludes relevant annotation, review, migration, and assignment
mutations, including mutation paths used by offline synchronization.

## Reviewer correction rounds

Version 3 also supports `ReviewCorrectionSubmitted`. A correction transaction
appends version/delete/disposition/companion events, renewed migration confirmation
where needed, cancelled competing leases, and this receipt in one atomic log
replacement. The receipt stores the immutable submission, rejected old-round
review, completed assignment and `Submitted` task state with no final outcome.
A submission may change each annotation ID or migration object group only once.
The writer and replay enforce this across all change kinds. A canonical skeleton
change must name its migration object group. New item-queue correction batches
record the current task definition in `correctionTask` on their first event.
Replay uses that definition and the image state before the first change (including
a guide companion change) to check the receipt's target fingerprint. Older
item-queue batches omit the definition. Replay checks their effect set and input versions but cannot recompute the pre-change fingerprint. Correction effects on another task must belong to a linked companion derived from a discovery changed by the same submission.
Whole-image review uses the fingerprint recorded when the assignment opened.
Replay applies the rejection to the captured round before creating the fresh round.
Derived `reviewCorrectionSubmissions` supports exact retries; missing historical
fields default empty. Existing `ReviewerCorrectionRecorded` events retain their
historical immediate-completion meaning. No old event is rewritten.

All annotation and migration changes remain independently replayable at every
event boundary. The publication transaction simulates the complete batch before
renaming the event log; caches and statistics are then rebuilt/invalidated through
the existing owner. Schema bundles, snapshots and offline wire states include
the receipt, but raw/offline commands cannot author it. Schema version remains 3;
version 2 cannot encode the new event.

## Historical missing-object review evidence

Active commands no longer create this evidence. Historical
`MissingObjectEvidenceRecorded` is a server-owned version-3 event appended in
the same atomic transaction as a final rejection and assignment completion,
before its `ReviewAssignmentFinished` boundary. Ordinary review retains its
`ReviewRecorded` event; decision revisions retain `ReviewRevisionCommitted`.
The evidence event contains the immutable request for retry comparison and the
server-derived dataset, image, task, assignment, review, reviewer, annotation
type, authoritative event timestamp, submission round, and normalized locations.
Marker IDs are local to one review and never reserve annotation identity.

Replay checks the exact completed review assignment, final rejection, round,
target set, actor, location validation, and terminal boundary before adding
`missingObjectEvidence` and `missingObjectSubmissions` to derived state. A
revision's evidence must equal its committed `missingObjects`. Existing records
have no evidence by default. Version 2 cannot encode the new event. Snapshots,
schemas, and offline bundle state preserve evidence; raw and offline mutation
paths cannot author it.

Active guidance comes from the latest effective rejected Task review in the
current authoritative submission round. Correction does not clear it; a true
resubmission does. An empty later rejection has no active locations. Superseded
rejections remain in history, and an effective replacement approval removes
that review's active guidance. Creating an annotation near a marker neither
resolves nor deletes evidence. Evidence does not count as an additional completed review.

## Review policy upgrade

Dataset configuration records `reviewPolicyVersion = 1`. Older configurations
without the marker upgrade under the repository's artifact-migration gate,
after any version-2 artifact migration and before ordinary commands can proceed.
The persisted schema remains version 3.

The upgrade preserves existing event bytes. It appends task-state and assignment
changes, rebuilds state caches, updates the generated schema, and publishes the
normalized configuration last. An interrupted upgrade resumes from the original
configuration and already committed image histories. Repeating it does not add
another copy of the same state changes.

A submitted task with a completed approval of every current object and its final
full-image target becomes `Completed`. A historical final rejection returns it
to `NeedsCorrection`. A final row lacking the current object decisions starts a
fresh submitted round, allowing the same reviewer to finish the work. Object-only
partial decisions remain in their original round. Retired pending states return
to `NeedsCorrection`; their old decisions are not treated as approvals.
Previously completed outcomes remain historical outcomes.

Outstanding leases from the old review configuration and retired assignment
kinds are cancelled as expired maintenance leases. Current authorized reviewers
can claim unfinished work with fresh identities. Retired role memberships are
removed without granting replacement roles. Other role memberships and tasks
that complete without review remain unchanged.

Captured historical review configurations retain their original serialization
for event replay and target-fingerprint validation. They never control current
scheduling or new task configuration. Completed historical reviews can be
revisited when the ordinary ownership, history, target and configuration checks
still hold after normalization. Snapshots and offline bundles retain audit
history and the replayed current state.

## Inspector return-to-review history

The server-owned version-3 `work_returned_to_review` event stores the complete
request and captured workflow definitions. The event envelope identifies the
image, actor, role and server timestamp; the request retains the reason and
explicit workflow selection. Review displays the reason. Labello sends no
notification.

One image transaction validates the complete selection and appends one event.
Replay checks the exact prior sequence, completed states, approval configuration,
lease boundary and authorized actor role, then starts fresh review rounds for
all selected tasks. On v4 this retires any outstanding migrated review for
those tasks without superseding more decisions. All current objects require
review before Overview. Existing annotations, decisions and assignment
history are preserved. The transaction follows the configuration guard, image lock,
reload/validate/simulate/append/replay/cache-invalidation order. Retries compare
the persisted request and actor before checking current eligibility.

No new state-cache field or schema version is introduced. Older version-2 and
version-3 histories still replay; version-2 output rejects this new event.
Generated schemas, snapshot event logs and offline bundle event fragments retain
it. Raw event and offline mutation interfaces cannot author it. A missing or
interrupted state cache rebuilds from the committed event log.

## Accepted model predictions

Schema 3 annotations may have immutable `prelabel` origin. It captures the exact
prediction and [execution provenance](prelabels.md#acceptance-and-history).
The accepting revision is human accepted-unchanged or edited; later versions
retain origin. Replay rejects duplicate suggestion acceptance and applies the
recorded confidence/IoU policy against existing boxes at the acceptance event.
Historical v2/v3 histories keep their existing meaning. V2 output rejects new
prelabel origins rather than dropping provenance. Schemas, snapshots and offline
bundles preserve it. New acceptance requires online signed-evidence validation;
ordinary/offline mutations cannot author a new `prelabel_suggestion` revision.

Server prediction execution may be `server_cpu`, `server_cuda`, or `server_web_gpu`.
All three retain server-generated trust through accepted origin, replay, snapshots
and offline wire data. Browser submissions cannot claim any server execution kind.
Historical CPU and browser execution values keep their existing meaning.

## Bounding-box visibility

Version-3 events may carry optional `boundingBoxVisibility` metadata containing
the server-selected `iouThreshold`. Replay applies the policy before the event
payload, preserving the review target selection and migration confirmation
semantics used at commit time. A failed event does not install a changed policy.
Version-2 events cannot carry this metadata. Older version-2 and version-3 events
without it retain historical unfiltered semantics until an event explicitly
installs a policy. No existing event bytes are rewritten.

`ImageState.boundingBoxVisibility` stores the replayed policy as an optional
field. Missing fields in historical state caches decode as absent. Live storage
reads overlay the current dataset setting without publishing that overlay as a
cache. The next successful transaction stamps the policy into events, after
which the persisted cache is again exactly reproducible from those events.
Snapshots preserve raw event history and replayed caches along with dataset
configuration; offline bundles retain the current policy. Offline mutations are
server-constructed and use the normal event transaction. Clients cannot select
the policy. Migration command resequencing stamps the selected server policy
onto its constructed events.

Hidden annotation IDs are derived, not persisted as deletion flags. Migration
confirmation hashes include skipped Pending target IDs when nonempty. Review
fingerprints include the current exclusions when nonempty.
Historical hashes and fingerprints remain unchanged for unfiltered histories.

## Objects and Overview events

The additive schema-3 `Workflow` payload contains `Prepared`, `AssignmentOpened`,
`ItemSeen`, `DraftSaved`, `EditsSaved` and `ItemConfirmed` variants. The event log
is authoritative for prepared sources and signed predictions, captured item leases,
permanent seen markers, partial work and exact-version completion receipts.
Version-2 encoding rejects these events; legacy decoding and historical completion
keep their existing meanings. No retrospective fallback exception is invented.

`Prepared` records the task's source identities, model/configuration digest,
generation key and ready/pending/failed status. Replacement preserves seen items,
and cannot introduce predictions into a displayed Overview or completed work.
`AssignmentOpened` captures object/Overview scope, task identity, exact review target,
any authorized fallback exception and the original history-visit identity.
`ItemSeen` is separate from claim/prefetch, so an unseen reservation can refresh.
Reopening history reuses an active lease only when it belongs to the requested
visit's lineage. An owned lease for the same item with another visit identity,
such as a fresh prefetch, is cancelled in the same event batch that opens the
history lease. The original visit keeps its position. Role, foreign-owner,
changed-work and history-window checks still apply before publication.
For a history Overview, replay can derive independent eligibility from the same
user's original displayed visit and an approved confirmation in that visit's
lineage. Captured target and task/Overview fingerprints must agree, and the
original visit must not have used fallback. Contributor history is preserved.
Earlier writers could carry this classification into a later round. Those
openings and decisions still replay. Live admission, display and mutation
require the original display sequence to follow the current submission
before treating a history approval as independent. This also applies to a
lease inherited from an earlier writer.
For a first independent Overview, replay tracks the exact assignment where
the reviewer first contributed a substantive draft. Further saves and resets
on that assignment preserve eligibility. Any other contribution by that
reviewer to the image ends this allowance.

Explicit takeover of a displayed legacy lease cancels it and opens its
tab-scoped successor in one transaction. The opening event ID binds both
assignment IDs with a BLAKE3 digest of their ordered JSON pair. Replay
transfers independent draft attribution only for this replacement, with
the same owner, task, visit, target and fingerprints. Reopening an unrelated
assignment from history cannot transfer attribution. The event format is
unchanged.
An unchanged migration annotation Overview revisit appends only its
`ItemConfirmed` receipt. It retains the original `MigrationFullImageConfirmed`
and task submission events, so review identity and completion credit do not reset.
For imported guides without a conversion selection, an Overview draft uses
`EditsSaved`. Submitting changes updates each edited guide’s disposition to
the new pose version and records the full-image confirmation against the
resulting state in the same transaction. This confirmation remains valid even
when submission precedes autosave. Other affected migrations still reopen.
Drafts alone create no pose versions.

`DraftSaved` records unfinished object geometry with a compare-and-swap sequence.
`EditsSaved` records incomplete Overview additions or review corrections as typed
proposals, separately from annotation versions and decisions. Reassignment can
resume them. `ItemConfirmed` binds the final annotation/review version, finishes
that item and supplies once-only score attribution. It does not finish a pending
Overview. A later receipt clears an earlier edit proposal logically; its audit
record remains. Review correction receipts preserve approvals for unchanged targets.
For correction commands, each event before the receipt carries the receipt ID
with a zero-based ordinal suffix. The actor and timestamp are constant across
the transaction. Replay retains each affected target's input on its first
mutation, including its version and prior geometry or disposition. The
receipt must account for the complete set of affected targets in the reviewed
task. A derived companion in the guide task is a side effect of the skeleton
change. The same domain validator checks the writer's inputs and these
replayed inputs. Replay also checks the actual resulting versions, geometry
and exclusions. The receipt clears the intermediate evidence.

Replay validates ownership, role, displayed state, item scope and sequence before
applying each event. Cache projection version 3 also distinguishes empty edit
proposals from contributions and records annotation versions revised in a displayed
Overview after their Objects pass finished. These revisions preserve the original
Objects receipt and score owner. Older caches rebuild from unchanged events.
Events at every committed boundary must replay to the same state. Snapshot and
offline serialization preserve the new fields; offline mutation cannot author
server-owned workflow events or bypass an online item lease.

A bundled bounding-box Objects confirmation uses the existing
`WorkflowEvent::ItemConfirmed` event. The transaction derives its event ID
from the dataset, actor, assignment, image, task, operation ID and expected
revision. A retry reauthorizes the annotator and checks the committed event log
under the image lock. The receipt survives a process restart and state-cache
rebuild. The annotation workspace also uses existing event kinds for its commands.
Its receipt identifies the committed draft, cancellation, visit opening or
renewal, migration full-image confirmation, or item confirmation. See [annotation command receipts and pose
drafts](persistence.md#annotation-command-receipts-and-pose-drafts) for retry
and recovery behavior.

## V4 pose events

Activation selects the version for every new event in the dataset, including
the first write to an image with only legacy history. Existing event bytes stay
intact. The repository binds the version and pose facts before replaying and
publishing a batch. New-dataset import initializes its own v3 history before
any upgrade.

A v4 event can carry a top-level `pose` field. On a pose workflow assignment
opening it captures the structural revision. The first draft on a fingerprint-proven legacy assignment records the pin on its lease renewal before recording the draft in the same transaction. On an annotation creation,
correction or compact import it associates each pose annotation ID with its
revision in that event. Authored versions and corrections must cite an active authoring
assignment named by the command whose lease expires after the event timestamp. New objects use that assignment's pinned revision. An edit or correction uses
the recorded revision of its target annotation version in the same template lineage.
Replay also accepts earlier events that used the authoring lease's exact revision. Imports and human geometry repairs by a data administrator omit the
assignment. A repair preserves the object's last recorded template revision,
or uses the task's current revision when the object has no pin. Replay keeps the association by
annotation ID and version. Each final skeleton must have the pinned slot order and obey its
visibility and optionality rules. Appending a structural template revision is a
configuration change. Fresh assignments capture the new pin. A history visit or a replacement for a pending pose draft retains the source lease pin. Replaying earlier
assignments and authored versions uses their recorded pins.

On `DraftSaved` or `EditsSaved`, the field holds one pinned draft per skeleton
in payload order. Each draft records a slot array in the pinned order.
`positioned` and `occluded` carry normalized coordinates. `absent` records a
deliberate answer and `unanswered` leaves the slot open. Replay checks the
redundant geometry against these values by slot name before applying the event.
Draft points may appear in any order. Duplicate and unknown names are invalid. A draft
saved in Overview can contain several objects under different revisions. Each
versioned edit keeps its target's pin, and each addition keeps the draft owner's
lease pin. The existing task, item, kind
and draft sequence resolve the latest edits after release and reacquisition.
Replay rejects a claim with a missing or mismatched pin when that claim would
resume a pinned draft.

V2 and v3 retain their historical encodings and digest inputs. The
reader rejects v4 pose metadata on those versions. An omitted legacy draft slot
or a legacy partial slot marked absent yields unanswered when projected onto a
proven baseline. The original event bytes retain the evidence. This rule
applies only when reading historical partial drafts. When a live assignment saves again after activation, its pin makes each supplied absent slot explicit. Omitted slots remain unanswered. A required slot can be absent in a partial draft when the layout allows absence, but must be positioned or occluded before final submission. An absent slot on a final annotation retains
its recorded state.

## V4 conversion selections

A data admin's `conversion_started` event binds one image to a job, source and
destination task fingerprints, conversion policy revision, target set and frozen
source versions. Each source fingerprint covers the serialized annotation
version with its deletion flag cleared. The selection records the flag separately
because deletion can tombstone a version without incrementing its number.
Reserved output IDs and spatial order are part of the target-set digest.

Replay checks the frozen version against annotation history. A changed guide
receives a correction dependency, or a guide-unavailable dependency after
deletion. An adopted import selection must match the complete existing target
set. Replay retains its dispositions and pass evidence. For an active historical
annotation lease it closes the lease and checks each guide against the latest
pass's recorded guide and disposition versions. Outstanding pass items retain
their disposition and receive a revisit dependency. Current work-item commands
append the existing audited disposition, geometry and confirmation events.

## Work migration at cutover

The offline upgrade appends a v4 `work_items_migrated` event to each affected
image. Its ID derives from the dataset, image, source-log digest and migrated
records. The event uses the final source event's timestamp. Historical events,
review IDs, annotation versions, authors and scoring events keep their original
bytes. The migration itself grants no contribution credit.

The event closes whole-image leases and records unfinished review targets.
A legacy review fingerprint includes overlapping box exclusions across the
entire image. If that fingerprint has changed for an ordinary review, the
upgrader replays the original assignment opening to verify its capture.
It requires the same task definition, submission round, targets, versions
and migration inputs. Every exclusion involving the task or its guide must
still match, whether that box was hidden or kept. Changes confined to other
tasks do not invalidate this review. A missing proof blocks the upgrade.

A reopened decision revision still requires the full fingerprint and
retains the IDs of the decisions it can replace. Confirming
a current item supersedes the corresponding prior decision. Migration passes
use the same visit transfer as in-place conversion. Their existing guide and
disposition versions determine which objects still require a visit.

Missing-object records retain their review IDs, rounds, locations and
attribution. Accepted predictions retain their original geometry, model
identity, execution and trust fields. A historical reviewer-correction export
decision binds its omission reason or inclusion to the completion event ID.
A new completion has its own export decision.

A migrated reopened approval or rejection can be corrected while its captured review work is pending. When an object correction regenerates a migration confirmation, the next Overview decision reviews the current hash and retires the captured confirmation for that task. Object approvals remain version-specific.
