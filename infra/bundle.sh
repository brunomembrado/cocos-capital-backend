#!/usr/bin/env bash
set -euo pipefail
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
pnpm exec esbuild src/adapters/socket.ts --bundle --platform=node --target=node24 --external:pg-native --outfile="$dir/socket.js"
zip -jq infra/socket.zip "$dir/socket.js" db/rds.pem
