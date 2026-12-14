# Stylus input

Use the primary pen tip like a mouse. Drag to draw, move or resize a box. Tap to
place a keypoint and drag to move it. Pan mode and the pan modifier take priority.
Two fingers can pan and zoom while the pen holds an edit.

After the first pen hover or contact, fingers on the image navigate and never draw
until the page is reloaded. Before that, a finger can annotate. Escape, lost
contact and an interrupted gesture discard the unfinished edit. Pressure, tilt,
eraser and barrel-button tools are unsupported. Palm rejection depends on the
device.

## Evidence

| Input | Status |
| --- | --- |
| Chromium, emulated pen and two-finger pinch in both contact orders | Passed in the browser qualification run |
| Firefox and WebKit desktop engines, emulated mouse input | Qualification journeys recorded. These engines ran no pen events |
| iPadOS Safari with Apple Pencil | **Not yet run.** Required before release |
| Other tablets, pens and browsers | Not yet run, no support claim |

The [accessibility and input record](archive/plans/frontend-rewrite/ledger/accessibility.md)
has versions, results and the commands that repeat the automated checks. Desktop
WebKit does not represent Safari on an iPad.

## Physical iPad procedure

Use a disposable dataset on an authenticated test deployment of the exact candidate
revision. Never enable local administrator login on a reachable deployment.

Record the candidate commit, iPad model, iPadOS and Safari versions, Pencil model,
orientation, browser zoom and Pencil or Scribble settings. Use one box workflow and
one pose workflow.

1. Draw a box with the pen. The preview follows the tip. Wait for **Saved to
   server**, then move and resize the box from each handle. Reload, choose
   **Take over** if asked, and check that one box has the intended geometry.
2. Place every point of a pose, then move some. Include rapid taps and taps without
   hover. Each tap makes one placement, with no accidental fit, pan or zoom.
3. Hold a pen edit and pan or pinch with two fingers. Repeat with the fingers down
   first. The edit stays under the pen, and lifting the fingers neither commits nor
   cancels it.
4. Lift the pen and drag one finger on blank image space. Nothing is drawn. Record
   palm contacts separately.
5. Interrupt a drag by switching apps and by rotating the device. No partial edit is
   saved and the next gesture works.
6. Operate drawers, menus, workflow selection and the folder picker with the pen.
7. Repeat in portrait, landscape, Split View and actual 200% browser zoom.
8. With a trackpad or mouse attached, alternate it with the pen.

Record each step as passed, failed or unavailable with a short symptom. Follow the
[redaction rules](operations.md#redaction). Claim support only for combinations that
passed every applicable step.
