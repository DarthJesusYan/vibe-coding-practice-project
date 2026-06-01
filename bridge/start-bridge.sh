#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if [[ ! -d "node_modules" ]]; then
  npm install
fi

: "${BRIDGE_PORT:=25566}"
export BRIDGE_PORT

node index.js
