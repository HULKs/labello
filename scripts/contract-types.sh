#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
schema=crates/labello-api/openapi.json
bindings=crates/labello-contract/generated/api.d.ts
temporary=$(mktemp -d)
trap 'rm -rf "$temporary"' EXIT
npx --yes openapi-typescript@7.10.1 "$schema" -o "$temporary/api.d.ts"
npx --yes --package typescript@5.9.3 tsc --strict --noEmit "$temporary/api.d.ts"
case "${1:-check}" in
    check) diff -u "$bindings" "$temporary/api.d.ts" ;;
    generate) cp "$temporary/api.d.ts" "$bindings" ;;
    *) exit 2 ;;
esac
