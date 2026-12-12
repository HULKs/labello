# Contribution scoring

Scores belong to one dataset and user. Contributor activity and score counts are
separate: `labeled` counts completed annotation Objects and Overview items,
whereas the score's daily `labels` counts individual annotation objects. A whole
skeleton is one item. An empty Overview advances activity and can earn a focus
bonus without increasing the label count. Item activity counts once per user,
image, task and item, including review items. Legacy submissions retain one
unit in the Overview slot. Legacy reviews retain distinct-decision counting.
Partial saves, Skip, retries and unchanged history reconfirmations add no
activity. These activity counts drive streaks.

## Rewards

Version 1 uses integer hundredths of a point. A one-keypoint skeleton earns 10
base points, each additional keypoint adds 5, and a bounding box earns 20. A
skeleton counts once, including its coordinate-free keypoint outcomes; autosaves
and editing individual points do not create additional labels.

An Objects confirmation earns the label reward immediately for its finisher.
Partial contributors receive no fraction of that reward. Overview awards any new
labels it completes, without awarding previously confirmed objects again.
Legacy whole-image submissions retain their historical reward timing. A manual
label adds 10% of base, and a label earned in the focused pass adds 25% of base.
Those percentages add together before the daily multiplier. Accepted prelabels
earn the ordinary base reward. Their recorded provenance survives later human
edits for scoring purposes. Automatic/import-only geometry and unchanged imported
acceptances earn no labeling reward. Attributable human edits of imports can earn
credit when submitted, without the manual-creation bonus.

Every 100 labels previously credited that UTC day increases subsequent labeling
rewards by 10%: labels 1–100 earn ×1.00, 101–200 earn ×1.10, and so on, with
×1.50 for label 501 onward. A box or whole skeleton advances the counter by one.
The counter resets at 00:00 UTC. Earlier rewards never change tier retroactively;
rejections do not reduce the daily counter. Deterministic submission timestamp,
image ID, event sequence, and annotation ID ordering resolves simultaneous work.

Reviewing an annotation earns 30% of its geometry's base value, once per reviewer
and annotation, regardless of approval or rejection. Task-wide final checks and
missing-object reports do not earn per-label review points.
Guided migration disposition reviews resolve to their recorded skeleton version;
object exclusions without a skeleton earn no label-based reward.

An effective label rejection deducts 50% of its original credited base value,
at most once per label. Multiple reviewers and correction attempts do not stack
deductions. A subsequently approved geometry correction earns its author 20% of
that base value, at most once; it does not refund the deduction. Current reviewer corrections earn their correction reward after the required
Overview approval. Valid object review decisions earn their review reward when
submitted; draft edits and partial saves earn none. Their task-wide rejection penalizes edited/removed labels, not unchanged
labels or missing objects added by the reviewer. Historical
`ReviewerCorrectionRecorded` events retain their immediate acceptance and correction
reward. Review and correction
rewards receive no bonuses and do not advance the daily label counter. Ordinary
acceptance earns no additional points. A task rejected for missing objects does
not penalize its valid labels.

Explicitly superseded erroneous rejection decisions are omitted when rebuilding
deductions. Correcting a real error does not supersede that rejection, so its
deduction remains. Revisions of the same annotation cannot earn a second labeling
reward. Linked object-group identities also prevent repeat label credit within a
task. Unlinked objects with newly generated IDs cannot be recognized reliably as
recreations of the same physical object; no geometry-based identity heuristic is
used.

## Focus workflow

Each UTC 20-minute window records the rule, winning annotation task and label
boost (25% of base). Rule 1 (also the default for unversioned selections) used
backlog. Rule 2 used marginal yield across Objects and Overview together.
Both rules continue to boost labels across the entire recorded task. Previously
recorded windows run to their original expiry, even across an upgrade.

New windows use rule 3. Selection takes each enabled workflow’s best annotation
pass from the shared queue ranking and compares the exact yields. It uses open
opportunities at the boundary, including the visibility policy, lease deadlines
and pending-Overview cap. A tie retains the previous task if still tied, then
uses task ID order. The winning task's current leading pass is recorded even if
the task stayed the same. Zero yield selects neither a task nor a pass.

Only the winning pass earns the bonus.

- **Objects** awards the boost on newly credited object confirmations.
- **Overview** awards the boost on new labels credited by the first annotation
  submission for an image and task. If that submission earns no new label,
  for example when checking previously confirmed objects or an empty image,
  the finisher receives **2.5 points** (25% of the minimum 10-point base).
  This goes into `labeling` without a manual bonus, daily multiplier or change
  to `labels`. It never stacks with a new label award.

An Overview bonus requires a matching annotation confirmation and task
submission in the same commit, in either ordinary or guided migration order.
A receipt alone, a review or a legacy whole-image submission cannot earn it.
The first submission consumes the opportunity even outside focus or before
rule 3. Reopening, resubmitting or changing workers cannot earn it again.
New labels added on a later visit still earn their ordinary label rewards.

Selection uses the event sequence prefix preceding the interval boundary and
the indexed images and workflow definitions at selection. Later edits leave
recorded winners and their awards intact.

The first statistics request or annotation submission needing an interval records
its selection durably. Initial activation and the first rule-3 selection start
at that request/submission timestamp, avoiding retroactive bonuses. Later
windows start at the interval boundary. Selections expire at the
next `:00`, `:20`, or `:40` boundary. Selection persists across restart and stays
fixed during the interval even when backlog or configuration changes. Unused
intervals require no background worker. The annotation panel names the rewarded
pass beside a gold lightning bolt and highlights its link. Only that link
describes the bonus to assistive technology. Task-wide windows mark both passes.

The bonus encourages balanced completion across tasks. It does not change
assignment order or guarantee that nearly complete images are selected first.

## Existing datasets and persistence

Historical label and review events are replayed under the same version-1 policy,
including historical daily tiers, rejection deductions, and attributable accepted
corrections. Missing author/source evidence is not invented. Old source annotations
must not be credited to the administrator who imported them. Focus bonuses begin
at activation; past focus selections are never inferred from today's backlog.

Per-image event logs remain untouched. Score totals are derived, cached with
statistics, and rebuildable. Existing selections in `.labello/scoring/focus-v1.json` remain
byte-for-byte intact. New selections append to `.labello/scoring/windows.jsonl`
under the same writer lock. Submission transactions wait for
the record and directory to sync before committing events that use the selection.
On restart, a complete newline-terminated record supplies the recorded winner.
Recovery discards an incomplete final write. Malformed complete records and
unknown policy versions fail closed. Snapshots and full-root backups include
both files when present. No root schema-version bump or historical
event migration is required. After a rule-3 record is committed, older readers
that support only rules 1 and 2 reject the scoring history. Keep a compatible
reader available for rollback and preserve both files intact.

## Leaderboard

Score is the default leaderboard metric. Its displayed value is
`floor(10 * sqrt(points))`; sorting and ties use exact underlying points so display
rounding cannot reorder contributors. Negative selected-period totals use the same
compression with a negative sign. Period totals include rewards and deductions
on their event dates; history graphs retain the existing cumulative-through-day
semantics. The podium keeps three slots and reports how many additional contributors tie with its last slot. Exact score hundredths are available on the podium.
An unreadable scoring version hides scores and leaves other metrics available.
