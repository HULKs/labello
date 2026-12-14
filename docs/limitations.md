# Current limitations

These boundaries describe current behavior. See [the documentation index](README.md)
for the supported workflows.

## Product and workflow

- Browser drafts recover unfinished work after a reload or sign-in. There is no offline
  annotation, synchronization or conflict resolution.
- Independent multi-annotator labeling and agreement calculation are not operational.
- [Prelabels](prelabels.md) support static float32 Ultralytics YOLO detection
  and pose ONNX exports. Server-managed box and pose generation requires Linux and uses native GPU
  providers with CPU fallback. Browser inference is unavailable. Model files are supplied by
  the operator. External prediction import is unavailable.
- Review has no swipe decisions.
- [Stylus input](stylus-input.md) has emulated browser coverage. iPadOS with Apple
  Pencil and other physical devices are unverified. Pressure, tilt, erasers and
  device-level palm rejection are unsupported.
- No screen reader has a verified support claim. WCAG 2.2 AA checks cover part of the
  client.
- Workflow suggestions rank available images within the selected role. Reviewers
  still need access to the dataset. See [Assignment](assignment.md#completion-balance).
- There is no native desktop client. Drafts from the retired client are not read.
- Return to review shows its reason to the reviewer but sends no notification.

## Persistence and compatibility

- Current dataset configuration and keybindings are versioned TOML, while image
  indexes, state, events, schemas, snapshots, and import records use JSON or
  JSONL.
- New datasets use v3. An operator upgrades v2 through v3 and activates v4 during
  maintenance. Pose template revisions, converting existing boxes and drafts with
  Not present answers need v4. Version 1 artifacts are rejected.
- Snapshots are downloadable annotation/audit packages, not complete backups.
  They omit image bytes, authentication state, user keybindings, and private
  import/export/prelabel control state, and there is no native snapshot-restore operation.

## Operations

- At 100,000 images and ten workflows, nine concurrent users waited 8 to 9 seconds at
  the 95th percentile for a claim and about 19 seconds for queue choices on a shared
  development host. [Target hardware](deployment.md#release-gates) is unmeasured.
- Ingest jobs and some derived caches are process-local and do not survive
  restarts as durable jobs.
- Configured cleanup of retained import jobs is not invoked or scheduled by the
  production server, and import API control/idempotency records have no complete
  retention lifecycle.
- `GET /health` is liveness only. `GET /deployment/readiness` checks
  dataset-root traversal and authentication-store loading for deployment
  admission, but it does not cover write capacity, free space, representative
  dataset reads, OAuth, or browser networking.
- Graceful shutdown is wired to Ctrl-C, but there is no application drain
  deadline or documented SIGTERM handler.
- Import format support is tested under configured limits, but official
  COCO-scale operation remains a separate performance gate.
- Import does not merge into existing datasets and does not support prediction
  or prelabel import, segmentation, remote sources, or archive sources.
  [Detection and pose export](export.md) supports explicit ground-truth
  round trips into new datasets; it does not restore native identities or history.
- Import publication, assignment locking, and in-memory caches assume one
  Labello server process per datasets root. Multi-process coordination is not
  supported, including on a shared network filesystem.
