#!/usr/bin/env bash
set -euo pipefail

BASE_PATH="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HOMFY_HOME="$BASE_PATH" npx tsx "$BASE_PATH/../src/cli/main.ts" "$@"
