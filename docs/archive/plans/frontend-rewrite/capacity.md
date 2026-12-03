# WP42 capacity measurements

## Reproduction

Run from the repository root on Linux. Use a fresh process for each sample.
The workload writes synthetic data beneath a disposable temporary directory.

```sh
mkdir -p target/scratch
export TMPDIR="$PWD/target/scratch"
cargo test --locked --release -p labello-api --lib nine_client_polling_performance -- --ignored --nocapture
LABELLO_BENCH_CAPACITY=1 cargo test --locked --release -p labello-api --lib nine_client_polling_performance -- --ignored --nocapture
LABELLO_BENCH_CAPACITY=cold cargo test --locked --release -p labello-api --lib nine_client_polling_performance -- --ignored --nocapture
cd apps/labello-web
npm ci
npx playwright install chromium
npm run test:e2e -- canvas-perf.e2e.ts --workers=1
npx vitest run --project 'component*' --reporter=verbose src/lib/inspect/capacity.svelte.spec.ts
```

The polling workload has 6,928 indexed images, eight boxes per image with
eight versions each and nine annotators doing five rounds. The capacity
workload starts with 100,000 indexed pending images and ten enabled box
workflows. All nine annotators contend for Overview on the same workflow.
The Inspect query filters by that workflow and pending status, sorts by
ascending path and returns 100 member tiles per page. The second half of the
cold traversal supplies 500 warm deep-page samples. Another reader probes
the last deep cursor about every 100 ms while claims run. Cold-contention mode
opens the nine workspaces first, then starts the first inspection read and all
nine acquisitions at the same barrier. Peak RSS includes
the fixture builder and all in-process clients. Backend timing stops after
decoding the response. First tile means the page containing the first tile;
the browser measurements below isolate rendering from HTTP and storage.

## Substitute host

Integration base `5ba614657372f302d22220e40b46d7f48ec99f67`. Both route
drivers use the backend at that revision. The candidate changes the test
workload only. Linux 6.8.12-9-pve, ZFS, AMD Ryzen 9 7950X3D, 32 logical
CPUs, 64 GiB RAM. Other builds shared the host. Rust 1.98.0
(88d9e12ae), Node 22.22.0, Playwright 1.65.1 and headless Chromium
159.0.8154.6. Application caches start empty for the cold inspection read.
The kernel filesystem cache stays enabled.

## Server results

The final release-mode driver has Git blob
`252f88e2386d6ff344f4b8cced648b2c14087681`. The table shows two fresh
100k × 10 runs. In the deep-cursor run, inspection warmed the ordered index
before the nine clients began. In the cold-contention run, the reader and
claimants started together.

| Metric | Deep-cursor run | Cold-contention run |
| --- | ---: | ---: |
| Cold / warm first page (ms) | 821.678 / 0.580 | 909.031 / 0.734 |
| Deep filtered p95 (500 pages, ms) | 0.433 | — |
| Deep cursor p95 before first invalidation (69 reads, ms) | 1.735 | — |
| Stale cursor rejection (ms) | 0.980 | — |
| First page after writers finish (ms) | 7.645 | 12.986 |
| Forced index rebuild to usable first page (ms) | 558.951 | 637.261 |
| Claim p95 (nine acquisitions, s) | 8.806 | 11.525 |
| Confirm p95 (nine commands, s) | 7.912 | 7.508 |
| Queue choices p95 (nine reads, s) | 21.504 | 23.543 |
| Process peak RSS (KiB) | 2,280,216 | 2,167,840 |
| Timed workload wall / process CPU (s) | 40.036 / 92.78 | 44.521 / 95.34 |

One generation change invalidated the probed cursor. The deep reader stopped
at the first 409. The subsequent restart read includes any outstanding
incremental refresh. The forced rebuild starts immediately after a full
index publication. With nine samples, nearest-rank p95 is the slowest claim.
In an earlier unsynchronized run under heavier host contention, claim p95
reached 27.095 s. Repeated target measurements matter for this queue.

Repeating the deep-cursor run with `LABELLO_BENCH_ROUNDS=2` exercised a
second acquire/display/confirm cycle per client. Across 18 cycles claim p95
was 7.038 s, confirm p95 9.553 s and queue choices p95 26.832 s. Deep p95
was 0.296 ms without writers and 0.597 ms during claims (52 probes).
Wall time was 67.598 s and peak RSS reached 3,041,468 KiB. These two rounds
measure a high-water mark, not a steady-state memory bound.

### Default nine-client comparison

Both release binaries used 712,309,248 bytes of synthetic event and state
fixtures, 45 cycles and the same integration backend. The legacy baseline
ran from a clean archive of the integration base. It claimed whole images,
submitted batches and polled availability. The port displays and confirms an
Objects item and asks for ranked queue choices. These figures compare the
cost of those user flows. They do not isolate a production-code speed change.
The legacy driver's p95 index is floor((n−1)×0.95), the candidate uses
nearest rank (the 42nd and 43rd of 45 samples respectively).

| Metric | Legacy driver | Web driver |
| --- | ---: | ---: |
| Claim p95 (ms) | 318.704 | 1,245.570 |
| Display p95 (ms) | — | 413.557 |
| Submit p95 (ms) | 292.146 | 614.972 |
| Availability / ranked queue choices p95 (ms) | 2,387.738 | 2,456.735 |
| Statistics p95 (ms) | 19.054 | 21.568 |
| Presence p95 (ms) | 54.478 | 27.422 |
| Wall / process CPU (s) | 12.649 / 24.97 | 14.267 / 35.03 |
| Logical bytes read | 609,273,490 | 1,183,682,080 |
| Peak RSS (KiB) | 521,876 | 530,000 |

## Browser

Chromium at 1440 × 1000, two 120-move gestures and 30 simulated claim
transitions per scene. Latency runs from the pointer timestamp to the first
task after the next animation frame. Each row has 242 samples.

| Boxes | Input to frame p50 / p95 / max (ms) | Click to selected assertion (ms) | Mean hover (µs) | JS heap after first / last claim (MiB) |
| ---: | --- | ---: | ---: | --- |
| 250 | 15.7 / 20.7 / 25.9 | 144 | 3.40 | 19.95 / 20.28 |
| 1,000 | 15.8 / 26.5 / 37.0 | 209 | 3.72 | 34.67 / 35.50 |

Both scenes ended with one live image URL. The Chromium Inspect component
probe mounted the production grid at 800 × 600. Mount through the first
decoded 160 × 120 local PNG and the task following the next animation frame
took 32.7 ms in one sample. The PNG and tile responses were supplied in
memory. Scrolling to the last image walked 2,000 synthetic 50-tile pages.
The window held eight pages (400 tiles), the grid rendered 24 tile links,
and scrolling back used one request to reload the first page. It retains a cursor per visited page. This measures
tile retention separately from total browser heap or thumbnail bytes.

## Release gate

A2 requires measurements and agreed ceilings on deployment hardware. No
signed numerical P0 budget was supplied. The release owner must repeat both
backend workloads and the browser probes on the intended machines, record
repeated cold and warm samples with the deployed filesystem and browser,
and sign the budgets and resulting verdict before cutover.
