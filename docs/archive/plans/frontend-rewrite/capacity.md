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

The repaired driver runs on integration base
`1f4169ffb0b65fb28e72321dcba7969f1991d8c1`. The legacy baseline and browser
measurements below were collected on `5ba614657372f302d22220e40b46d7f48ec99f67`.
The integration update changed deployment and replay-capture tooling.

The substitute host ran Linux 6.8.12-9-pve on ZFS with an AMD Ryzen 9
7950X3D, 32 logical CPUs and 64 GiB RAM. Other builds shared the host. Rust 1.98.0
(88d9e12ae), Node 22.22.0, Playwright 1.65.1 and headless Chromium
159.0.8154.6. Application caches start empty for the cold inspection read.
The kernel filesystem cache stays enabled.

## Server results

Release driver Git blob `1fed2f36e6c426f7dcc1b4e1a6b109cda0e1f03f`. Each run opened all workspaces
before starting the nine claimants. Timed workload totals exclude setup. The deep-cursor run
warmed the inspection index before claims. Cold-contention mode started its
first read alongside claims. After publication the rebuilt page matched the
stable prepublication total and ordered image IDs.

| Metric | Deep-cursor run | Cold-contention run |
| --- | ---: | ---: |
| Cold / warm first page (ms) | 738.210 / 0.432 | 827.550 / 0.565 |
| Deep filtered p95 (500 pages, ms) | 0.334 | — |
| Deep cursor p95 before first invalidation (60 reads, ms) | 0.623 | — |
| Stale cursor rejection (ms) | 0.905 | — |
| First page after writers finish (ms) | 8.319 | 8.479 |
| Forced rebuild through verified first page (ms) | 490.729 | 503.106 |
| Claim p95 (nine acquisitions, s) | 7.508 | 7.414 |
| Confirm p95 (nine commands, s) | 7.025 | 6.528 |
| Queue choices p95 (nine reads, s) | 19.026 | 19.157 |
| Peak RSS (KiB) | 2,249,684 | 2,238,772 |
| Timed workload wall / process CPU (s) | 35.138 / 89.33 | 34.512 / 90.31 |

The deep reader stops at the first 409. With nine samples, nearest-rank p95
is the slowest claim. With `LABELLO_BENCH_ROUNDS=2`, the 18 cycles took
55.825 s and peak RSS reached 3,220,884 KiB. Claim p95 was
7.054 s, confirm 6.711 s and queue choices 20.338 s.
The earlier qualification measured 8.806–11.525 s for one-round claim p95
and 21.504–26.832 s for one- and two-round queue-choice p95 on this shared host.

### Why distinct users wait for queue choices

Repeat the deep-cursor command with `LABELLO_BENCH_QUEUE_TIMING=1` and
`LABELLO_BENCH_CLIENTS=1`, then `9`, each in its own process. Both runs
use the same 100k × 10 catalog. Each client reads queue choices twice after
confirm. The second read can race another client's mutation. Timings below
are wall-clock seconds. Scan intervals include scheduler delays.

| Metric | One annotator | Nine distinct annotators |
| --- | ---: | ---: |
| Direct hit / hit after waiting / scan | 1 / 0 / 1 | 8 / 0 / 10 |
| Scan generations, acquisition through completion | 12–12 | 76–108 |
| Generation changed while waiting / during scan (counts) | 0 / 0 | 7 / 1 |
| Refresh lock wait, median / p95 per scan | 0.000 / 0.000 | 9.590 / 17.756 |
| Collect image states, median / p95 per scan | 0.223 / 0.223 | 0.189 / 0.270 |
| Rank queues, compute expiry and store, median / p95 per scan | 2.383 / 2.383 | 1.995 / 2.529 |
| First / repeat queue-choice route p95 | 2.704 / 0.131 | 18.689 / 20.007 |
| Claim route p95 | 5.648 | 7.235 |

The refresh lock serializes misses across distinct user/role keys. A cache
hit bypasses that lock. Each miss collects up to 100,000 polling states
and ranks opportunities for the ten workflows. When a mutation advances the
generation during a scan, the cache declines to store the obsolete result.
In this run one scan crossed generations 76 to 108. Nine more scans ran
at generation 108. Eight immediate repeats hit. Differing user keys still
required fresh ranking at that stable generation.
Claims use a separate acquisition path. These timings do not attribute
claim latency to the queue-choice lock.

The remaining capacity work is to test reuse of generation-scoped,
user-independent candidate data with the exact actor's lease and review
eligibility applied at read time. Compare CPU, peak RSS and p95 under the
same load and invalidate on writes and lease expiry. Sharing final queue
results across users would change ownership or independent-review answers.
Concurrent full scans would trade lock wait for CPU and memory contention.

### Default nine-client comparison

Both release binaries used 712,309,248 bytes of synthetic event and state
fixtures and 45 cycles. The legacy baseline ran from a clean archive of the
earlier integration revision listed above. It claimed whole images,
submitted batches and polled availability. The port displays and confirms an
Objects item and asks for ranked queue choices. These figures compare the
cost of those user flows. They do not isolate a production-code speed change.
The legacy driver's p95 index is floor((n−1)×0.95), the candidate uses
nearest rank (the 42nd and 43rd of 45 samples respectively).

| Metric | Legacy driver | Web driver |
| --- | ---: | ---: |
| Claim p95 (ms) | 318.704 | 847.342 |
| Display p95 (ms) | — | 254.832 |
| Submit p95 (ms) | 292.146 | 387.502 |
| Availability / ranked queue choices p95 (ms) | 2,387.738 | 1,932.078 |
| Statistics p95 (ms) | 19.054 | 15.808 |
| Presence p95 (ms) | 54.478 | 19.682 |
| Wall / process CPU (s) | 12.649 / 24.97 | 11.188 / 27.29 |
| Logical bytes read | 609,273,490 | 1,183,682,075 |
| Peak RSS (KiB) | 521,876 | 521,080 |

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

The WP41 live export journey previously created `live-finallive-export` when
the import form combined its suggested ID with the entered ID. Keep that
intermittent failure open for the import-form owner to reproduce.
