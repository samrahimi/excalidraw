#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# start.sh — set up the Python virtual environment and launch the FastAPI
# backend for the Excalidraw Chat Agent.
#
# Usage:
#   cd examples/chat-agent/python-backend
#   ./start.sh
# ---------------------------------------------------------------------------
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# ── Python venv ──────────────────────────────────────────────────────────────
if [ ! -d "venv" ]; then
    echo "[setup] Creating Python virtual environment..."
    python3 -m venv venv
fi

source venv/bin/activate

echo "[setup] Installing / updating dependencies..."
pip install -r requirements.txt -q

# ── Check for Claude CLI ──────────────────────────────────────────────────────
if ! command -v claude &>/dev/null; then
    echo "[setup] Claude CLI not found — installing via npm..."
    npm install -g @anthropic-ai/claude-code
fi

# ── Export API key from .env (for the Claude CLI subprocess) ─────────────────
if [ -f ".env" ]; then
    # Export each non-comment key=value pair
    set -o allexport
    # shellcheck disable=SC1091
    source .env
    set +o allexport
fi

echo ""
echo "✓ Python backend starting on http://localhost:8000"
echo "  WebSocket canvas bridge: ws://localhost:8000/ws/canvas/{session_id}"
echo ""

exec python main.py
