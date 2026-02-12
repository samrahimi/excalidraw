#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# start.sh — start both the Python backend and Next.js frontend, streaming
#            both their outputs to this terminal with coloured prefixes.
#
# Usage (from the examples/chat-agent directory):
#   chmod +x start.sh   # first time only
#   ./start.sh
#
# Press Ctrl-C once to cleanly stop both processes.
# ---------------------------------------------------------------------------
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$SCRIPT_DIR/python-backend"
FRONTEND_DIR="$SCRIPT_DIR"

# ── Colours ──────────────────────────────────────────────────────────────────
CYAN='\033[1;36m'
MAGENTA='\033[1;35m'
RESET='\033[0m'

# ── Cleanup on exit ───────────────────────────────────────────────────────────
BACKEND_PID=""
FRONTEND_PID=""

cleanup() {
    echo ""
    echo "Shutting down..."
    [ -n "$BACKEND_PID"  ] && kill "$BACKEND_PID"  2>/dev/null || true
    [ -n "$FRONTEND_PID" ] && kill "$FRONTEND_PID" 2>/dev/null || true
    wait 2>/dev/null || true
    echo "Done."
}
trap cleanup EXIT INT TERM

# ── Helper: prefix every line of a process's output ──────────────────────────
# Usage: run_prefixed COLOR "LABEL" cmd [args...]
run_prefixed() {
    local color="$1" label="$2"
    shift 2
    # Run the command; pipe stdout+stderr through awk for the prefix
    "$@" 2>&1 | awk -v color="$color" -v label="$label" -v reset="$RESET" \
        '{ print color label reset "  " $0; fflush() }' &
    # Return the PID of the *command*, not awk.
    # The command is the second-to-last background job; we grab it via the
    # process substitution trick below instead.
}

# ── Python backend setup ──────────────────────────────────────────────────────
echo "Setting up Python backend..."

cd "$BACKEND_DIR"

if [ ! -d "venv" ]; then
    echo "  Creating Python virtual environment..."
    python3 -m venv venv
fi

source venv/bin/activate
pip install -r requirements.txt -q

if ! command -v claude &>/dev/null; then
    echo "  Claude CLI not found — installing via npm..."
    npm install -g @anthropic-ai/claude-code
fi

# Export .env vars (ANTHROPIC_API_KEY etc.) into the current shell so they
# are inherited by the backend subprocess.
if [ -f ".env" ]; then
    set -o allexport
    # shellcheck disable=SC1091
    source .env
    set +o allexport
fi

# ── Next.js frontend setup ────────────────────────────────────────────────────
echo "Setting up Next.js frontend..."

cd "$FRONTEND_DIR"

if [ ! -d "node_modules" ]; then
    echo "  Installing npm dependencies..."
    npm install
fi

# ── Launch ────────────────────────────────────────────────────────────────────
echo ""
echo "Starting services..."
echo ""

# Backend — run inside its own directory so relative imports work
cd "$BACKEND_DIR"
python main.py 2>&1 | awk -v c="$CYAN" -v r="$RESET" \
    '{ print c "[backend] " r $0; fflush() }' &
BACKEND_PID=$!

# Frontend
cd "$FRONTEND_DIR"
npm run dev 2>&1 | awk -v c="$MAGENTA" -v r="$RESET" \
    '{ print c "[frontend]" r " " $0; fflush() }' &
FRONTEND_PID=$!

echo "  Backend  PID $BACKEND_PID  → http://localhost:8000"
echo "  Frontend PID $FRONTEND_PID → http://localhost:3000"
echo ""
echo "  Press Ctrl-C to stop both."
echo ""

# Wait for either process to exit (abnormal termination)
wait -n 2>/dev/null || wait
