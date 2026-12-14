# Dataset administration

A bootstrap administrator creates datasets. Within a dataset, the data-admin
role manages configuration and membership; annotator and reviewer are separate
permissions. Any member can inspect images and view statistics.

## Create or reuse a schema

Choose **New dataset** from Datasets. **Empty** starts without a schema. **Copy schema**
lists datasets where you have data-admin access. The preview shows class
names and colors and lists the workflows. The remaining sources [import](import.md) existing
labels. Creation requires bootstrap-administrator authority. If a schema source
becomes unavailable, creation fails and no dataset is created.

| Copied | Omitted |
| --- | --- |
| Class and task IDs, names, relationships | Images, annotations, reviews, assignment history |
| Workflow settings and instructions text | Source users, roles, ingestion paths, balance settings |
| Skeleton specifications and ordered keypoints | Tutorial image references and prelabel bindings/models |
| Current skeleton layout from an upgraded source | V4 template history, migration configuration and guide links, original dataset identity |

Copied skeleton workflows use ordinary annotation and retain their review
settings. They do not require imported guide boxes or migration confirmation.
The source dataset keeps its migration configuration and history. This applies
to newly created copies; existing datasets are not changed retroactively.

The datasets are independent after creation. Matching IDs, unchanged definitions,
and matching [export selections](export.md#compatible-exports-from-copied-schemas)
produce compatible class indices and keypoint layouts. Later edits or different
selections can break that compatibility.

## Configure a dataset

Admin sections share one set of staged changes. **Save changes** writes them together.
If someone else saved first, reapply your changes on top of theirs or discard them.
Staged changes stay on the device and can be restored after you leave.

| Section | Use |
| --- | --- |
| Overview | Dataset name and the next setup steps |
| People | Assign annotator, reviewer and data-admin roles |
| Images | Configure relative filesystem roots, upload folders, scan for images |
| Schema | Define classes, box and pose workflows, pose templates, review and instructions |
| Automation | Work queue, [models and predictions](prelabels.md), and [converting boxes to poses](migration.md) |
| Snapshots | Create and download annotation snapshots |
| Exports | Preview, build and download detection or pose archives |

A pose template that recorded poses depend on is pinned. Changing labels,
descriptions or colors keeps the pin. Changing point IDs, order, requirements,
permitted states or connections creates a revision, and you confirm where each old
point goes. Existing poses keep their recorded layout.

An approval workflow requires one reviewer. Without approval review, annotation
submission completes the task. The legacy `allowReviewerCorrections` setting
remains readable but no longer disables corrections. Instructions show the title,
text and example images.

**Confirmed assignments before suggesting a switch** sets how many objects or
Overview images a worker confirms in the selected pass before Labello can
suggest a switch. An empty pass can offer other work immediately. The form accepts
1 through 32 and defaults to 8. The legacy balance window stays readable for
rollback. See [assignment](assignment.md#completion-balance).

Under **Automation → Work queue**, **Queue diagnostics** reports the saved
configuration and completed images. If independent reviewers are missing for
the last workflow, check **People**. Assign reviewers who have not contributed
to those images and keep a separate person available for Overview after Objects.
The panel also reports the Overview backlog, independent review coverage
across submitted workflows, estimated completions and switches per active
person-hour, median completion time, the oldest eligible work and time to
confirm the first assignment after a workflow switch. Explicit responses cover voluntary suggestions only. See
[queue diagnostics](api.md#queue-diagnostics) for the sampling limits.

## Add images

Use relative filesystem image roots or upload a browser folder, then ingest.
Ingestion indexes image bytes and deduplicates by BLAKE3 identity. Existing image
IDs and known duplicate paths survive reconciliation. A filename alone is not
image identity. Ingest job status is process-local and does not survive restart
as a durable job.

Raw image ingestion does not import external labels. Use [dataset import](import.md)
for a new dataset from supported YOLO or COCO ground truth.

## Inspect and return work to review

Inspect lists every image to any dataset member, as a grid or table. Search by image
ID, hash or path, and filter by workflow, status, class, who changed an image and when.
The address bar keeps the filters and the open image, so a link reopens the same view.
The grid shows the latest changes first in one continuous list. Rows fit
portrait and landscape images together without cropping them. Drag the right
rail to browse by image number or select the count to jump to a position. **Show annotations on thumbnails**
toggles thumbnail annotations. Open an image for the complete set of marks.
When the dataset changes, choose **Refresh** to update the list and its marks.

A workflow filter includes images with Pending status. With no workflow selected,
Completed requires every configured workflow to be complete, including disabled ones.

Open an image to see its boxes and poses, history and workflow status. **Overlays**
selects what is drawn and never changes the annotations.

Reviewers and data admins can use **Return to review** on completed approval workflows
with a reason of at most 2000 UTF-8 bytes. All selected workflows must be enabled,
completed, without a live assignment and have valid review targets. Imported ground
truth has review disabled by default; enable approval review before returning it. A
conflict changes nothing and keeps the reason.

Returning preserves geometry and past decisions, clears the final outcomes and starts
fresh review rounds. Every object and full-image check needs a new decision. The
reviewer sees the reason. No notification is sent.

## Statistics and scores

Statistics opens over the current screen without releasing work. Choose one dataset or
all accessible datasets.

- **Progress** leads with fully labeled images and the number of workflows left per
  image. Excluded imported coverage stays outside the denominator.
- **Leaderboard** ranks contributors for the selected UTC period.
- **Activity** shows daily confirmed work and contributor history.

[Scoring](scoring.md) defines rewards, daily tiers, focus bonuses and displayed scores.

Daily streaks require 20 annotation items or 30 review items per dataset
per UTC day. Each completed Objects item and Overview item counts once per user,
image and task. A whole skeleton is one item; partial saves, Skip and unchanged
history reconfirmations add no credit. Legacy image/task submissions retain one
unit, shared with any later Overview receipt to avoid duplicate credit. The workspace
header shows the streak and both daily goals, and opens Statistics.

## Snapshots and exports

Snapshots contain metadata and replayable annotation/audit history, including
committed import provenance and scoring focus history. They omit images,
authentication, user keybindings, and private import/export jobs. There is no
native snapshot restore. Use the full-root [backup procedure](operations.md#backup-and-restore)
for recovery.

[Dataset export](export.md) produces verified archives with original images and
complete labels. It has explicit completeness and round-trip boundaries and
requires current DataAdmin access, including when downloading retained jobs.

## Revisioned administration API

Clients can stage edits to settings and membership together using the configuration
endpoint. Save the revision returned when the form opened. On a 409, fetch the
current form and reapply or discard the staged edits. Each `changed` field error
identifies a path and supplies its current value as JSON text in `params.current`.
The server rejects self-demotion and removal of the last data admin before commit.
For schema copy, send the preview revision at creation. If the source changes,
preview again before creating the destination.

## Tutorial images

List dataset-relative PNG, JPEG or WebP paths in each task’s
`instructions.exampleImages`. Paths use forward slashes. Hidden components,
absolute paths and traversal are rejected at save. A member can fetch each
configured image by task and list index. The Linux server opens it beneath
the dataset without following symlinks, checks its signature against the
extension and limits the response to 8 MiB. Missing or unsupported files
return 404 for that index. The instructions dialog shows
the other examples and marks that one unavailable.
