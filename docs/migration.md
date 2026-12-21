# Guided box-to-pose migration

Migration turns bounding boxes into poses. The source boxes are frozen when it
starts. Each one needs one human-placed pose or an audited exclusion, followed by a
full-image check. Start a migration during [import](import.md#mapping-and-workflow-semantics)
or from **Admin > Automation > Convert boxes to poses**.

## Resolve each guide

The Objects pass zooms to the source box and shows it as a dashed, read-only
guide while you place keypoints. Press `R` to frame the box again. If the box
has changed, the dotted outline shows its shape at the start of migration.
If it was deleted, only the original outline remains.

- **Save object** stores the pose and opens the next box.
- **Skip** keeps partial work and leaves the box in the queue.
- **Exclude object** records a category, and a note where required, for a box that gets
  no pose.

Place each point, or mark it Occluded or Not present where allowed. Not present applies
to one point, exclusion to the whole object. A saved pose needs at least one point on
the image. If a source box changed meanwhile, saving or excluding confirms its current
version. Historical all-absent versions still replay, but must be redrawn or excluded
before another version is saved.

## Finish the image in Overview

Overview shows the image's resolved boxes, remaining guides and added poses.
The Inspector and canvas description count visible poses from resolved boxes as
references. Only selectable poses, such as editable discoveries, get list entries.
New or edited discoveries show **Discovery draft** until the saved version appears.
During rapid placement, each pending discovery keeps its own draft label.

- Select a resolved box and choose **Revisit source box** to edit it. Saving it returns
  to the leased image.
- To add a pose without a source box, place its points and choose **Save discovery**.
  With a one-point template, the next click on blank image space saves the current
  discovery and starts another. You can keep placing points while earlier
  discoveries save. Labello queues them on this device and saves them in order,
  leaving the last one editable. Choose **Save discovery** for that last point.
- Choose **Submit image** after every box is resolved. Saving discoveries does not submit.

For a multi-point template, finish and save each discovery before starting the next.
For a one-point template, clicking blank space still adds a new pose after you
drag a point. To reposition a point, drag it, use the arrow keys, or select its
name in the Inspector and click its new position. **Add missing object** in the
Inspector or action search (default shortcut `M`) leaves point editing without
saving. Escape on the canvas also leaves a completed selection when a new pose
is available.

A discovery lost between a save and its reply can be compared with the remembered
input and restored as a draft. Previous can reopen a submitted Overview. Submitting
it unchanged preserves the original confirmation and adds no credit.

For guides set up during import and still outside a conversion job, edit poses
directly in Overview. Labello saves the changes as a draft, including after
**Previous**. **Submit image** applies the changes even if autosave has yet to
finish. **Delete pose** is available for discoveries. For a pose tied to a
source box, use **Exclude object** in Objects and give a reason.

## Companion boxes

A discovery also creates a linked bounding box in the guide workflow, in the same
transaction. The box uses its Visible and Occluded points and spans at least 15% of
image width and height, with a one-pixel minimum. It shifts inward at image edges.
Existing and independently edited boxes keep their geometry.

In the guide workflow, an untouched linked box appears as the pose points that
created it. Objects frames those points closely so you can draw the replacement
box. Press `R` to return to the points. **Next guide** saves and focuses the next
set of points. The guide workflow enters Needs correction and follows ordinary
box review.

Derived boxes follow pose edits and removal. An independent box edit, review, changed
configuration or competing assignment prevents an automatic overwrite. **Reconcile
companion box** replaces it after you confirm the displayed box and pose versions.
Missing historical provenance stays unresolved. Reads never invent a box.

## Review migration work

Objects reviews each pose, exclusion and discovery. Overview then checks the full
image. A reviewer can change an exclusion reason in the Inspector, or select an eligible
excluded box in Overview and place its pose as part of the correction. Pose review never
approves the linked box, which has its own review.

For transactions and compatibility, see [assignment](assignment.md#migration-companions),
the [API](api.md) and [event history](event-history.md#discovered-migration-companions).

## Convert an existing box task

A data admin can convert boxes on an activated v4 dataset. Choose an enabled box
workflow and a destination with the same single class: an unused pose workflow, one
that is already being migrated, or a new one copied from a pose workflow. The panel
shows a live count and anything that blocks the start. It counts again if the boxes
change and asks only when the outcome differs.

Admission freezes visible source boxes in spatial order on each indexed image,
including detached images. It reserves a skeleton ID for each box. Added source
boxes and discovered companions do not extend that selection. A new destination
stays disabled during setup. Annotators can continue working on source boxes.
An edit or deletion of a frozen guide requires a decision against its current
version. The workspace shows the frozen and current versions and identifies the
reserved output. Saving the converted object or recording a reasoned exclusion
resolves the guide. Overview and independent companion review follow the rules
above.

Adopting a guided workflow preserves its target IDs, existing skeletons, authors,
exclusions and review history. Adoption closes the old whole-image annotation
lease. An unfinished correction pass contributes each outstanding guide to
Objects. A matching recorded pass item carries forward. Current item leases and
review assignments keep their existing owners. Canceling setup retains all
committed selections. Starting the same conversion with a new operation ID
continues from its saved selections after a fresh preview. A changed source or destination configuration blocks resume.

At annotation Overview, selecting a resolved guide for inspection leaves its
disposition intact. An explicit revisit records the group on the displayed
Overview lease. Reloading the queue in its owning workspace returns the same
active lease and generation, including the selected guide. Another tab for the
same worker can see the lease read-only. A pending guide prevents a fresh
Overview claim. Saving or excluding the selected guide against the current
versions resumes the full-image check.
A companion reconciliation is a separate decision. It replaces the selected
discovery's box using the exact pose and box versions shown to the worker.
Independent box review and the old version's history remain available.
