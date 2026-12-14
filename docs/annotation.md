# Annotation and review

Open a dataset and choose Annotate or Review. Opening the page reserves nothing.
Select a workflow, then choose **Start labeling** to reserve its next item. Inspect
browses images without reserving work.

## Annotate

A workflow has two passes. **Objects** shows one box or whole pose at a time.
**Overview** shows the full image to add what is missing. An image's Overview opens
once its Objects work is done, and both passes are required.

Confirm an object with **Confirm & next**. In Overview, use **Submit & next**, or
**Confirm no objects** when the image has none of the class. The next item in the
same pass opens directly.

Draw a box by dragging, then move it or resize it from its handles. With the canvas
focused, the arrow keys move a box by one original pixel, or ten with Shift. Alt
with an arrow key resizes it.

Answer each point of a pose as placed, Occluded or Not present, where the workflow
allows it. A pose needs an answer for every point and at least one point on the
image. A pose counts as one item.

A predicted object opens as a suggestion. Edit it if needed and confirm it, or
discard it. Annotators do not choose or run models. See [prelabels](prelabels.md).

For boxes that become poses, see [guided migration](migration.md).

## Previous, Skip and switching workflows

**Previous** returns through this workflow's recent items. **Skip** keeps partial
work, releases the item and prefers another. Leaving the workflow saves and releases
what this tab reserved.

After a confirmation, Labello may suggest switching between Objects and Overview
or changing workflows. Choose **Stay here** to keep the current pass. When the
pass runs out, Labello offers the other pass of the same workflow first.
**Continue with other workflows** in Settings opens the suggestion automatically
only when the current pass is empty. The [assignment](assignment.md) guide
defines eligibility and completion.

## Canvas and shortcuts

Use `+` and `-`, scroll or pinch to zoom. Press `0` or double-click to fit the image,
and `R` to return to the current object. Hold the pan modifier (Ctrl by default) and drag,
drag with the middle button, or press `P` for Pan mode. See
[stylus input](stylus-input.md) for pen and finger behavior.

Next to the Workflow panel toggle above the image, choose **Instructions** (`?`)
to read the workflow guide or **Load original detail** (`L`) to replace the
compressed preview (maximum edge of 1280 pixels) with the original. Geometry always uses original pixels, so switching changes
neither the view nor the annotation.

Press Ctrl+K, or Command+K on macOS, to search every available action and its
shortcut. These are the common defaults:

| Action | Key |
| --- | --- |
| Confirm, submit or approve | `Space` |
| Previous item / Skip | Left arrow / `X` |
| Undo / Redo | Ctrl+Z / Ctrl+Shift+Z |
| Delete selected object | `Delete` |
| Accept / discard suggestion | `A` / `D` |
| Occluded / Not present | `H` / `N` |
| Workflow panel / Inspector | `W` / `I` |
| Instructions | `?` |
| Approve / reject in review | `Y` / `N` (on poses, `N` stays with the points) |
| Show the original submission in review | `O` |

Change shortcuts in **Settings** (Ctrl+comma). They belong to your account and apply
to every dataset on the server. Right-click and side mouse buttons can be bound too.

A completion needs a fresh press. Holding a key completes at most one item.

## Review and correct

Review opens after annotation Overview is submitted. Objects reviews one object at a
time and Overview reviews the full image. **Approve** accepts an unchanged
submission. Edit it and choose **Submit correction** to publish a correction. A
comment is optional, up to 2000 UTF-8 bytes.

Added objects go through Objects review, then Overview. Geometry changes need another
Overview, while approvals of unchanged objects stay valid. Reviewers do not review
their own work unless no independent work exists, in which case the exception is
recorded. See [review eligibility](assignment.md#review-eligibility-and-corrections).

The Inspector shows the submitter, the changes and the saved reasons for this image
and workflow. When no review work is left, **Previous** can reopen your latest
eligible review. Its decision stays in force until you submit another.

## Saved work, tabs and recovery

Routine saves happen silently. The current picture stays in place until the
next image is ready. If Labello cannot protect a draft or confirm a save, the
decision bar explains how to continue.

Only one tab can edit an item. Another tab shows it read-only with **Take over**.
After a takeover, reload or reassignment, unsynced input appears under **Changes from
an earlier session**. Copy or discard it there. Labello never applies it without
your choice when the item has changed. A pending save in another tab can
finish after takeover. The list updates as those changes reach this device
or the server. A discard question keeps only the listed changes that still
need your decision. Later arrivals stay available for a separate choice.
If the browser cannot delete a copy, the entry stays available to copy or
discard again. If a save succeeded but the browser could not clear the old
copy, keep the saving tab open while it retries. On reload, Labello tries to
finish interrupted deletions when you reach the same item. A browser crash or
blocked storage can leave an older copy to review. A late save that resolves
the last entry closes the unsaved-work question without leaving or signing out.

Drafts belong to one account on one browser and server. They are recovery copies,
not offline work. Drafts from the retired client are not read.

When the server is updated, the tab reloads once its work is saved. If it cannot
confirm that, it asks first.
