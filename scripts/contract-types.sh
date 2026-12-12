#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
schema=crates/labello-api/openapi.json
bindings=crates/labello-contract/generated/api.d.ts
temporary=$(mktemp -d)
trap 'rm -rf "$temporary"' EXIT
cp scripts/contract-tooling/{package.json,package-lock.json} "$temporary/"
npm ci --prefix "$temporary" --include=dev --ignore-scripts --no-audit --no-fund
"$temporary/node_modules/.bin/openapi-typescript" --default-non-nullable false "$schema" -o "$temporary/api.d.ts"
"$temporary/node_modules/.bin/tsc" --strict --noEmit "$temporary/api.d.ts"
case "${1:-check}" in
    check) diff -u "$bindings" "$temporary/api.d.ts" ;;
    generate) cp "$temporary/api.d.ts" "$bindings" ;;
    *) exit 2 ;;
esac
