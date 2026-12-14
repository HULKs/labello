# Browser keyboard and pointer qualification

The [qualification suite](../../../../../apps/labello-web/e2e/qualification) runs against the release web bundle and the same disposable Axum fixture as the Chromium live suite. Each project opens its own browser context. Fixture setup creates synthetic work through the API. Keyboard tests reach controls with Tab or Shift+Tab and activate them with the keyboard.

## Running the journeys

Build the server and storage tools with the [web verification profile](../../../../verification.md#web-client). In `apps/labello-web`, use Node 22 and the committed npm lockfile. Install the Playwright engines on a host with their system libraries.

```sh
npm ci
npx playwright install chromium firefox webkit
python3 scripts/test-ports.py LABELLO_E2E_WEB_PORT LABELLO_E2E_API_PORT -- npx playwright test --config playwright.qualification.config.ts
```

Select one engine with `--project=chromium`, `--project=firefox` or `--project=webkit`. The suite uses one worker and zero retries. The live configuration disables traces, video and HAR collection. A matching Playwright browser server on loopback can supply the engines through `PW_TEST_CONNECT_WS_ENDPOINT`. For that configuration the Linux browser container and the local fixture must share the same loopback network.

## Coverage

| Journey | What the test observes |
| --- | --- |
| Sign-in and reflow | Keyboard focus on the named sign-in button, text and focus-ring contrast against their resolved backgrounds, 44 px minimum target size, horizontal overflow at compact and desktop widths, and enlarged root text. The narrow desktop layout models the CSS viewport at 200% zoom. |
| Administration and Statistics | A failed configuration read exposes Try again. Keyboard activation recovers the saved dataset name. Opening Statistics moves focus into the dialog. Tab stays inside, and Escape returns focus to the button that opened it. |
| Annotation and review | Move the Objects box by ten original pixels and confirm it. In Overview, focus its initially unselected option, press Space, check the selection and coordinates, then submit and approve through Review. |
| Migration | Assign point answers on each frozen guide and submit the resolved image in Overview. Verify the per-point states, the resolved guide count and the command receipts. |
| Capture loss | Release an active pointer capture through the DOM during a real drag. The browser emits the loss event. The Left field increases during motion, returns to its original value after capture loss and a new drag saves once. Chromium uses a CDP pen. Firefox and WebKit use browser-generated mouse input. |
| Mixed contact | With Chromium CDP, overlap a two-finger pinch and a primary pen edit in both contact orders. Check zoom and the real draft receipt. |

## Initial run and independent review

The release frontend, Axum and upgrade tools came from integration `ace613974a816f8eaf7b8fe57cd1042af1aad2c5`. On a Fedora Linux 42 x86-64 host, rootless Podman ran the locked Playwright 1.65.1 browsers in `mcr.microsoft.com/playwright:v1.65.1-noble`, image digest `sha256:766137e2d9caad4744187e53cdc89320ba6f2eb57cff097374020944b44dd0a9`. One worker ran all three projects with zero retries.

| Desktop engine | Passed | Input exercised |
| --- | ---: | --- |
| Chromium 159.0.8154.6 | 7 | Keyboard, CDP pen, two-finger pinch with the pen down in both contact orders |
| Firefox 159.0 | 5 | Keyboard and browser-generated mouse input |
| WebKit 27.2 | 5 | Keyboard and browser-generated mouse input |

Independent review of `dcdac554a56504194ee16821688469f2c564708c` ran the same Noble engines. Chromium passed seven cases, Firefox passed four of five, and WebKit passed five. On Firefox the conversion shortcut left the optional point unanswered. It happened in two of five additional first attempts. Three separate controls exposed gaps in the original assertions. Suppressing Space on the already-selected box, swallowing pointer motion before capture loss, or keeping focus on Close still allowed the corresponding tests to pass.

The four skipped cases are the two Chromium CDP mixed-contact probes in each other engine. In Firefox, removing the focused Try again button left focus on the document body. A diagnostic tab sequence reached the Statistics button with Shift+Tab from the recovered form. The driver now chooses Tab or Shift+Tab from the actual focus on each press.

## Review follow-up on integrated WP41

The tests use integration `08e96fe4f1266ac3ad3214a9930c88c126962343`, which includes the accepted partial WP41 journeys. Three Chromium control runs suppressed one input each. With Space suppressed, the Overview box stayed unselected. Suppressing pointer movement kept Left at 400 during the drag. Suppressing Tab kept Close focused instead of moving to Statistics scope. Each control failed at the corresponding assertion.

Both retained Firefox failure screenshots showed the first guide with the left hand unanswered. Five new first attempts using the original sequence completed both guides. All ten N keydowns reached the focused canvas with an active left slot and an available answer. In a separate controlled run, the browser completed its first IndexedDB draft read but the harness held the application's completion callback. The first guide and active slot were visible, the canvas had focus, and N left the point unanswered while editing was gated. Releasing the read exposed the optional answer. On the same guide, N then changed the state to absent. The failed historical runs did not record editability at keydown, so their cause remains unconfirmed.

The updated journey checks the rendered guide changes between leases, the left slot is active and unanswered, its Not present answer is enabled and the canvas has focus before pressing N. Statistics checks movement from Close to Statistics scope and back, then crosses both ways between Close and the final Ball boxes workflow link. In the first combined run, all three engines failed the boundary assertion because the workflow link follows the image link. The corrected run passed seven Chromium cases, five WebKit cases and four of five Firefox cases. The Firefox failure expected its first Tab to focus the scope selector. A focused Firefox run observed the dialog's scrollable body as an intermediate tab stop in both directions in all three contexts. The next Tab reached Statistics scope, and the final link and Close wrapped in both directions. The assertion follows that extra step only when the scrollable ancestor actually has focus.

## Remaining qualification

Full WP43 acceptance depends on the integrated WP41 consumers, keyboard and recovery checks for the remaining panels (including import, export, predictions and the actions overlay), and the physical runs in the [roadmap](../roadmap.md). The desktop probes cover a subset of WCAG 2.2 AA criteria. Run NVDA with Firefox on Windows for spoken names, states, focus changes and live regions. Record device and OS versions for iPadOS Safari with Apple Pencil, palm rejection, contact loss and actual 200% zoom. A physical mouse and trackpad run remains open. See the [stylus procedure](../../../../stylus-input.md) for the manual gestures.
