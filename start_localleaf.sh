#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PAPER_DIR="${1:-}"
PORT="${2:-8765}"

echo "Starting LocalLeaf on http://127.0.0.1:${PORT}/ ..."
if [[ -n "$PAPER_DIR" ]]; then
    exec python3 "$SCRIPT_DIR/server.py" --dir "$PAPER_DIR" --port "$PORT"
else
    exec python3 "$SCRIPT_DIR/server.py" --port "$PORT"
fi
