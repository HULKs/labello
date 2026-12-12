#!/usr/bin/env bash
# Build the pre-retirement server and independent replay oracle for disposable live fixtures.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
revision=5f5521ae4e2483070e1c1bacbce320d6084ce34e
cache="$root/target/scratch/frozen-reader/$revision"
target="$cache/target"
mkdir -p "$cache"
exec 9>"$cache/build.lock"
flock 9
if [[ ${1:-} == --ci ]]; then
    # Only the CI live stage shares dependency builds across these two
    # workspaces. Their Labello packages have overlapping names and versions.
    target="$root/target/web-live"
    cargo clean --locked --workspace --target-dir "$target" >&2
fi
if [[ ${1:-} == --ci || ! -x "$cache/bin/labello-server" || ! -x "$cache/bin/labello-replay-capture" ]]; then
    if ! git -C "$root" cat-file -e "$revision^{commit}" 2>/dev/null; then
        ref=refs/heads/evidence/wp45-frozen-reader-5f5521ae
        git -C "$root" fetch --no-tags --depth=1 origin "$ref:refs/labello/wp45-frozen-reader" >&2
        test "$(git -C "$root" rev-parse refs/labello/wp45-frozen-reader)" = "$revision"
    fi
    mkdir -p "$cache/source" "$cache/bin"
    git -C "$root" archive "$revision" | tar -x -C "$cache/source"
    (
        cd "$cache/source"
        # Use the historical native toolchain without installing its browser target.
        CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 cargo +1.98.0 build --locked --target-dir "$target" -p labello-server -p labello-storage \
            --bin labello-server --bin labello-replay-capture
    ) >&2
    for name in labello-replay-capture labello-server; do
        install -m 755 "$target/debug/$name" "$cache/bin/$name.next"
        mv "$cache/bin/$name.next" "$cache/bin/$name"
    done
    if [[ ${1:-} == --ci ]]; then
        (cd "$cache/source" && cargo +1.98.0 clean --locked --workspace --target-dir "$target") >&2
    fi
fi
printf '%s\n' "$cache/bin"
