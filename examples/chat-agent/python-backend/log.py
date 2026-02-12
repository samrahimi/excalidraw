"""
Real-time terminal logger for the Excalidraw Chat Agent.

Writes colourised, structured output to stdout as the agent works —
text and thinking content are streamed character-by-character as they
arrive from the model; headers are printed once per block.

Set NO_COLOR=1 to disable ANSI colour codes.
"""

from __future__ import annotations

import json
import os
import sys
from datetime import datetime


# ── ANSI helpers ───────────────────────────────────────────────────────────────

_USE_COLOR = os.environ.get("NO_COLOR", "") == "" and sys.stdout.isatty()


def _c(*codes: int) -> str:
    return f"\033[{';'.join(str(c) for c in codes)}m" if _USE_COLOR else ""


RESET      = _c(0)
BOLD       = _c(1)
DIM        = _c(2)

FG_BRIGHT_WHITE   = _c(1, 97)
FG_BRIGHT_YELLOW  = _c(1, 93)
FG_BRIGHT_CYAN    = _c(1, 96)
FG_BRIGHT_GREEN   = _c(1, 92)
FG_BRIGHT_MAGENTA = _c(1, 95)
FG_BRIGHT_RED     = _c(1, 91)
FG_BRIGHT_BLUE    = _c(1, 94)

FG_YELLOW  = _c(33)
FG_CYAN    = _c(36)
FG_DIM     = _c(2)
FG_DIM_CYAN = _c(2, 36)


def _w(text: str) -> None:
    """Write directly to stdout and flush immediately."""
    sys.stdout.write(text)
    sys.stdout.flush()


def _rule(char: str = "─", width: int = 76) -> str:
    return char * width


# ── Logger ─────────────────────────────────────────────────────────────────────

class AgentLogger:
    """
    Streaming-aware terminal logger.

    Tracks whether we're currently inside a TEXT or THINK block so that
    block headers only print once, and a trailing newline is emitted when
    the block type changes or a non-streaming event interrupts it.
    """

    def __init__(self) -> None:
        self._streaming: str | None = None  # "text" | "thinking" | "input" | None

    # ── Session / HTTP / WS lifecycle ─────────────────────────────────────────

    def session_start(self, session_id: str, is_new: bool) -> None:
        self._end_stream()
        label = "NEW SESSION" if is_new else "RESUMED SESSION"
        ts = _ts()
        _w(f"\n{FG_BRIGHT_BLUE}{_rule('═')}{RESET}\n")
        _w(f"{FG_BRIGHT_BLUE}{BOLD} {label}{RESET}  {DIM}{session_id}   {ts}{RESET}\n")
        _w(f"{FG_BRIGHT_BLUE}{DIM}{_rule('═')}{RESET}\n")

    def http_chat(self, session_id: str) -> None:
        _w(f"{FG_DIM}[{_ts()}] POST /api/chat   session={session_id}{RESET}\n")

    def ws_connect(self, session_id: str) -> None:
        _w(f"{FG_DIM}[{_ts()}] WS connect      session={session_id}{RESET}\n")

    def ws_disconnect(self, session_id: str) -> None:
        _w(f"{FG_DIM}[{_ts()}] WS disconnect   session={session_id}{RESET}\n")

    # ── User input ────────────────────────────────────────────────────────────

    def user_message(self, text: str) -> None:
        self._end_stream()
        _w(f"\n{FG_BRIGHT_WHITE}{BOLD} USER ▶{RESET}\n")
        for line in text.splitlines():
            _w(f"   {line}\n")

    # ── Streaming model output ────────────────────────────────────────────────

    def text_delta(self, text: str) -> None:
        if self._streaming != "text":
            self._end_stream()
            _w(f"\n{FG_BRIGHT_WHITE}{BOLD} TEXT{RESET}  ")
            self._streaming = "text"
        _w(text)
        sys.stdout.flush()

    def thinking_delta(self, text: str) -> None:
        if self._streaming != "thinking":
            self._end_stream()
            _w(f"\n{FG_YELLOW} THINK{RESET}  {DIM}")
            self._streaming = "thinking"
        _w(text)
        sys.stdout.flush()

    # ── Tool calls & results ──────────────────────────────────────────────────

    def tool_call(self, tool_id: str, name: str, inp: dict) -> None:
        self._end_stream()
        short = name.replace("mcp__canvas__", "")
        _w(f"\n{FG_BRIGHT_GREEN}{BOLD} TOOL ▷  {short}{RESET}  {DIM}id={tool_id}{RESET}\n")
        inp_str = json.dumps(inp, indent=2, ensure_ascii=False)
        for line in inp_str.splitlines():
            _w(f"         {DIM}{line}{RESET}\n")

    def tool_start(self, tool_id: str, name: str) -> None:
        """Announce a tool call and start streaming its JSON input."""
        self._end_stream()
        short = name.replace("mcp__canvas__", "")
        _w(f"\n{FG_BRIGHT_GREEN}{BOLD} TOOL ▷  {short}{RESET}  {DIM}id={tool_id}{RESET}\n")
        _w(f"         {FG_DIM_CYAN}")
        self._streaming = "input"

    def input_fragment(self, text: str) -> None:
        """Append a raw JSON fragment to the active tool-input stream."""
        _w(text)
        sys.stdout.flush()

    def tool_result(self, tool_id: str, result: str, is_error: bool) -> None:
        self._end_stream()
        if is_error:
            color, label = FG_BRIGHT_RED, " RESULT ✗"
        else:
            color, label = FG_CYAN, " RESULT ◀"
        _w(f"\n{color}{BOLD}{label}{RESET}  {DIM}id={tool_id}{RESET}\n")
        for line in result.splitlines():
            _w(f"         {DIM}{line}{RESET}\n")

    # ── Canvas WebSocket messages sent to the frontend ─────────────────────────

    def canvas_ws_send(self, msg: dict) -> None:
        self._end_stream()
        msg_type = msg.get("type", "?")
        _w(f"\n{FG_BRIGHT_MAGENTA}{BOLD} CANVAS →  {msg_type}{RESET}\n")
        t = msg_type

        if t in ("create_diagram", "insert_diagram"):
            mermaid: str = msg.get("mermaid", "")
            desc = msg.get("description", "")
            if t == "insert_diagram":
                x, y = msg.get("x_offset"), msg.get("y_offset")
                _w(f"         {DIM}x_offset={x}  y_offset={y}{RESET}\n")
            if desc:
                _w(f"         {DIM}desc: {desc}{RESET}\n")
            _w(f"         {DIM}mermaid ({len(mermaid)} chars):{RESET}\n")
            for line in mermaid.splitlines():
                _w(f"           {DIM}{line}{RESET}\n")

        elif t == "add_shape":
            spec = msg.get("spec", {})
            _w(f"         {DIM}{json.dumps(spec, ensure_ascii=False)}{RESET}\n")

        elif t == "remove_shape":
            _w(f"         {DIM}shape_id: {msg.get('shape_id')}{RESET}\n")

        elif t == "modify_shape":
            _w(f"         {DIM}shape_id: {msg.get('shape_id')}{RESET}\n")
            _w(f"         {DIM}changes:  {json.dumps(msg.get('changes', {}))}{RESET}\n")

        elif t == "preview_url":
            _w(f"         {DIM}url:  {msg.get('url')}{RESET}\n")
            _w(f"         {DIM}desc: {msg.get('description', '')}{RESET}\n")

        elif t == "clear_canvas":
            pass  # no extra detail needed

    # ── Turn completion ───────────────────────────────────────────────────────

    def session_id_saved(self, claude_session_id: str) -> None:
        """Log the Claude CLI session ID captured for future resume."""
        _w(f"{DIM} claude_session_id saved: {claude_session_id}{RESET}\n")

    def agent_done(self) -> None:
        self._end_stream()
        _w(f"\n{FG_BRIGHT_BLUE}{BOLD} DONE ✓{RESET}  {DIM}{_ts()}{RESET}\n")
        _w(f"{DIM}{_rule()}{RESET}\n\n")

    def agent_error(self, detail: str) -> None:
        self._end_stream()
        _w(f"\n{FG_BRIGHT_RED}{BOLD} ERROR ✗{RESET}  {DIM}{_ts()}{RESET}  {detail}\n")
        _w(f"{DIM}{_rule()}{RESET}\n\n")

    # ── Internal ──────────────────────────────────────────────────────────────

    def _end_stream(self) -> None:
        """Close an active streaming block with a trailing newline."""
        if self._streaming == "thinking":
            _w(f"{RESET}\n")
        elif self._streaming == "text":
            _w("\n")
        elif self._streaming == "input":
            _w(f"{RESET}\n")
        self._streaming = None


def _ts() -> str:
    return datetime.now().strftime("%H:%M:%S")


# ── Module-level singleton ────────────────────────────────────────────────────

LOG = AgentLogger()
