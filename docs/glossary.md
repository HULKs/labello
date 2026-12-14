# Product glossary

This is the vocabulary for application-provided UI text. Names supplied by users,
such as dataset names, class names, keypoint names, and workflow names, remain
user content. API fields, event names, persisted identifiers, and file-format
terms keep their compatibility spellings.

## Using the glossary

Use the canonical name for the same action or concept in every view, including
buttons, menus, headings, dialogs, status messages, shortcut search, tooltips,
and accessible names. Context may qualify an action, for example "Retry import"
or "Open settings". Sentence case, grammatical plurals, and lowercase words in
sentences do not create new concepts. Explanations must preserve the glossary's
meaning. Icon-only controls keep the complete contextual accessible name.

Compact forms are allowed only where listed below. A binding that dispatches
different operations in different phases lists the concrete glossary names in
shortcut help and search. A shared shortcut does not make its operations equivalent.

The names in the interface come from
[`strings/en.ts`](../apps/labello-web/src/lib/strings/en.ts) and the action catalog.
Buttons, menus, shortcut search and tooltips share the same entry. Add a product
concept here before introducing it there.

## Work

| Name | Meaning |
| --- | --- |
| Dataset | Images, workflow configuration, annotations and their history, managed together. |
| Workflow | A configured labeling process for one annotation type and class. The API and dataset files call it a task. |
| Objects | The pass that annotates or reviews one object at a time. |
| Overview | The pass that checks the full image after its Objects work. |
| Assignment | Work reserved by one person. |
| Object | An entity in an image. It can have a linked box and pose. |
| Annotation | A saved box or pose describing an object. |
| Box | A rectangular annotation. Also bounding box. |
| Pose | An annotation of named points and their states. The API and dataset files call it a skeleton. |
| Suggestion | A model prediction awaiting a human decision. Administration and technical pages say prediction or prelabel. |
| Visible, Occluded, Not present | A point seen directly, a point placed despite being hidden, and an allowed point without a position. |
| Source box, guide | Read-only geometry used to place another annotation. |
| Discovery | A pose added in Overview for an object without a source box. |
| Companion box | The box linked to a discovery. |
| Exclusion | A recorded reason for leaving an object out. |
| Draft | Changes not yet committed by a save or submit action. |
| Template | The ordered points and connections of a pose workflow. Recorded poses keep the revision they used. |

## Status

| Name | Meaning |
| --- | --- |
| Pending | Not started. |
| In progress | Work underway. |
| Awaiting review | Submitted and waiting for a reviewer. |
| Needs correction | Returned for changes. |
| Completed | All completion requirements met. |
| Approved, Rejected | Review decisions, distinct from workflow status. |
| Saved on this device, Saved to server | A recovery draft in this browser, and work accepted by the server. |

## Actions

| Name | Meaning |
| --- | --- |
| Start labeling | Reserve the next item in the selected workflow. |
| Confirm & next | Confirm the current object and open the next one. |
| Submit & next | Submit this image and open the next one. |
| Confirm no objects | Record that the image has no object of this class. |
| Approve | Accept an unchanged submission. |
| Submit correction | Publish changes to a submission. |
| Previous, Skip | Return to earlier work. Keep partial work and release the item. |
| Take over | Edit here an item open in another tab. |
| Reset | Discard changes to the current image. |
| Fit, Refocus, Pan | Show the whole image. Center the current object. Move the view. |
| Return to review | Reopen completed workflows for a new review. |

## Places and administration

| Name | Meaning |
| --- | --- |
| Annotate, Review, Inspect, Admin | The dataset screens. Inspect browses without reserving work. |
| Workflow panel, Inspector panel | The side panels for choosing work and for the current object's details. |
| Statistics, Settings | Progress and contributor activity. Personal shortcuts and preferences. |
| Activity | Running and recent jobs in the app bar. Within Statistics, confirmed daily work. |
| Instructions | Guidance for the selected workflow. Configuration calls it a tutorial. |
| Annotator, Reviewer, Data admin | Permissions within one dataset. |
| Schema | Classes, workflows and pose templates. |
| Automation | Work queue, models, predictions and box conversion. |
| Import, Export | Create a dataset from supported ground truth. Download detection or pose data. |
| Snapshot | Captured metadata and history. It has no image bytes and cannot be restored by Labello. |
| Score, Streak | Contribution points. Consecutive qualifying UTC days. |
| Split | A partition such as train, validation or test. |
