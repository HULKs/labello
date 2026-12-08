# Objects initial framing and connection indicator

Synthetic disposable fixture, Chromium production bundle, 1440 × 900 CSS pixels, DPR 1, 100% zoom, Graphite. No user datasets or credentials.

- before.png: the first displayed Objects item using WorkCanvas and ConnectionStatus from f05f5493ccc69ac1d90304525438ae6bec7b4837. It shows the full image without automatic target focus.
- after.png: the same fixture and viewport using 3a3604879468746dcf7626c435642bede150a935. The first visible image is already focused around the target.
- before-indicator.png and after-indicator.png: matched 44 × 44 connection-button crops. The corrected indicator draws both circles around one SVG center. The old CSS circles were geometrically centered too; this change removes differing shadow/border rasterization.

Captures temporarily instrumented the existing Data Saver live journey to capture before its first-frame assertion. The before run failed that assertion and the after run passed. Temporary test and source changes were restored. The live journey also samples visible frames, compares the initial transform to Refocus, preserves manual navigation after original-detail loading, and focuses the next object on the same image.
