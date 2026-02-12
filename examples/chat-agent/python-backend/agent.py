"""
Agent manager — wraps ClaudeSDKClient with:
  • Per-REQUEST ClaudeSDKClient instances (fresh anyio context each time)
  • Conversation continuity via ClaudeAgentOptions.resume (session_id from ResultMessage)
  • In-process MCP server with Excalidraw canvas tools
  • SSE event streaming: text deltas, thinking deltas, tool use, errors
  • Sandbox directory management per session
  • Verbose real-time terminal logging via log.LOG

WHY a fresh client per request:
  ClaudeSDKClient internally maintains a persistent anyio task group for its
  _read_messages coroutine.  That task group is bound to the anyio context of
  the call that invoked connect().  FastAPI runs each HTTP request in its own
  anyio context, so reusing a client across requests leaves the background task
  orphaned — receive_response() then hangs forever waiting on a dead channel.

  The fix is: create a new ClaudeSDKClient for every turn, but pass
  `resume=session.claude_session_id` so the Claude CLI reloads the conversation
  history from disk and the model sees the full prior context.
"""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
from typing import Any, AsyncGenerator, Optional

from claude_agent_sdk import (
    AssistantMessage,
    ClaudeAgentOptions,
    ClaudeSDKClient,
    ResultMessage,
    TextBlock,
    ThinkingBlock,
    ToolResultBlock,
    ToolUseBlock,
    create_sdk_mcp_server,
    tool,
)
from claude_agent_sdk.types import StreamEvent
from fastapi import WebSocket

from log import LOG


# ── Session state ─────────────────────────────────────────────────────────────

class SessionData:
    def __init__(self, session_id: str) -> None:
        self.session_id = session_id

        # Sandbox directory — all agent file work lives here
        self.sandbox_dir = Path(f"/tmp/excalidraw-agent-{session_id}")
        self.sandbox_dir.mkdir(parents=True, exist_ok=True)

        # Current canvas elements (updated by WebSocket messages)
        self.canvas_elements: list = []

        # Active WebSocket connection to the frontend
        self.canvas_ws: Optional[WebSocket] = None

        # Claude CLI session ID for resuming the conversation across HTTP requests.
        # None on the first turn; populated from ResultMessage.session_id after that.
        self.claude_session_id: Optional[str] = None

        # Per-request lock — prevents concurrent queries on the same session
        self.lock: asyncio.Lock = asyncio.Lock()


# ── Agent manager ─────────────────────────────────────────────────────────────

class AgentManager:
    def __init__(self) -> None:
        self.sessions: dict[str, SessionData] = {}

    # ── Session lifecycle ─────────────────────────────────────────────────────

    def _get_or_create(self, session_id: str) -> SessionData:
        if session_id not in self.sessions:
            self.sessions[session_id] = SessionData(session_id)
        return self.sessions[session_id]

    def register_canvas_ws(self, session_id: str, ws: WebSocket) -> None:
        self._get_or_create(session_id).canvas_ws = ws

    def unregister_canvas_ws(self, session_id: str, ws: WebSocket) -> None:
        session = self.sessions.get(session_id)
        if session and session.canvas_ws is ws:
            session.canvas_ws = None

    def update_canvas_state(self, session_id: str, elements: list) -> None:
        session = self.sessions.get(session_id)
        if session:
            session.canvas_elements = elements

    # ── Public run entry point ────────────────────────────────────────────────

    async def run(
        self,
        session_id: str,
        messages: list[dict],
        canvas_elements: list,
    ) -> AsyncGenerator[dict, None]:
        session = self._get_or_create(session_id)
        session.canvas_elements = canvas_elements

        async with session.lock:
            async for event in self._run_session(session, messages):
                yield event

    # ── Session runner ────────────────────────────────────────────────────────

    async def _run_session(
        self,
        session: SessionData,
        messages: list[dict],
    ) -> AsyncGenerator[dict, None]:
        is_new = session.claude_session_id is None
        LOG.session_start(session.session_id, is_new=is_new)

        latest = self._extract_latest_message(messages)
        LOG.user_message(latest)

        # Build a fresh MCP server + client for this request.
        # A new client is required every time because ClaudeSDKClient binds its
        # internal anyio task group to the calling context, and FastAPI creates a
        # new async context per request.  We regain conversation history by
        # passing resume=claude_session_id to the CLI.
        canvas_mcp = self._build_canvas_mcp(session)

        options_kwargs: dict[str, Any] = dict(
            system_prompt=self._build_system_prompt(session),
            permission_mode="bypassPermissions",
            allowed_tools=[
                # Built-in Claude Code tools
                "Read",
                "Write",
                "Edit",
                "Bash",
                "Glob",
                "Grep",
                # MCP canvas tools
                "mcp__canvas__create_diagram",
                "mcp__canvas__insert_diagram",
                "mcp__canvas__view_canvas",
                "mcp__canvas__clear_canvas",
                "mcp__canvas__add_shape",
                "mcp__canvas__remove_shape",
                "mcp__canvas__modify_shape",
                "mcp__canvas__register_preview",
            ],
            mcp_servers={"canvas": canvas_mcp},
            cwd=str(session.sandbox_dir),
            include_partial_messages=True,
            model="claude-opus-4-6",
            env={"ANTHROPIC_API_KEY": os.environ.get("ANTHROPIC_API_KEY", "")},
        )

        # Resume from previous turn if we have a CLI session ID
        if session.claude_session_id:
            options_kwargs["resume"] = session.claude_session_id

        options = ClaudeAgentOptions(**options_kwargs)
        client = ClaudeSDKClient(options)
        await client.connect()

        try:
            await client.query(latest)
            async for event in self._stream_response(session, client):
                yield event
        finally:
            LOG.agent_done()
            await client.disconnect()

    # ── Streaming response handler ────────────────────────────────────────────

    async def _stream_response(
        self,
        session: SessionData,
        client: ClaudeSDKClient,
    ) -> AsyncGenerator[dict, None]:
        # Maps content_block index → tool_id for tools announced via streaming.
        # Used to avoid double-logging when the AssistantMessage arrives.
        streaming_tool_ids: dict[int, str] = {}

        async for message in client.receive_response():

            # ── Real-time partial events ───────────────────────────────────────
            if isinstance(message, StreamEvent):
                raw = message.event
                event_type = raw.get("type", "")

                if event_type == "content_block_start":
                    # Announce tool calls immediately as they start
                    block = raw.get("content_block", {})
                    if block.get("type") == "tool_use":
                        idx = raw.get("index", 0)
                        tool_id = block.get("id", "")
                        tool_name = block.get("name", "")
                        short_name = tool_name.replace("mcp__canvas__", "")
                        streaming_tool_ids[idx] = tool_id
                        LOG.tool_start(tool_id, short_name)
                        yield {"type": "tool_start", "id": tool_id, "name": short_name}

                elif event_type == "content_block_delta":
                    delta = raw.get("delta", {})
                    dtype = delta.get("type", "")
                    idx = raw.get("index", -1)

                    if dtype == "text_delta":
                        text = delta.get("text", "")
                        if text:
                            LOG.text_delta(text)
                            yield {"type": "text", "content": text}

                    elif dtype == "thinking_delta":
                        thought = delta.get("thinking", "")
                        if thought:
                            LOG.thinking_delta(thought)
                            yield {"type": "thinking", "content": thought}

                    elif dtype == "input_json_delta":
                        fragment = delta.get("partial_json", "")
                        if fragment:
                            tool_id = streaming_tool_ids.get(idx, "")
                            LOG.input_fragment(fragment)
                            yield {"type": "input_fragment", "id": tool_id, "fragment": fragment}

            # ── Complete assistant messages ────────────────────────────────────
            elif isinstance(message, AssistantMessage):
                for block in message.content:
                    if isinstance(block, ToolUseBlock):
                        display_name = block.name.replace("mcp__canvas__", "")
                        # If not already announced via streaming, log the full call now
                        if block.id not in streaming_tool_ids.values():
                            LOG.tool_call(block.id, block.name, block.input)
                        # Always emit tool_use to deliver the complete parsed input
                        yield {
                            "type": "tool_use",
                            "id": block.id,
                            "name": display_name,
                            "input": block.input,
                        }

                    elif isinstance(block, ToolResultBlock):
                        result_text = _extract_text(block.content)
                        is_error = bool(block.is_error)
                        LOG.tool_result(block.tool_use_id, result_text, is_error)
                        yield {
                            "type": "tool_result",
                            "tool_use_id": block.tool_use_id,
                            "result": result_text[:300],
                            "is_error": is_error,
                        }

                    # TextBlock / ThinkingBlock: already sent via StreamEvent deltas

            # ── Final result ──────────────────────────────────────────────────
            elif isinstance(message, ResultMessage):
                # Persist the CLI session ID so the next turn can resume
                if message.session_id:
                    session.claude_session_id = message.session_id
                    LOG.session_id_saved(message.session_id)

                if message.is_error:
                    LOG.agent_error(str(message))
                    yield {"type": "error", "message": "Agent returned an error"}

    # ── Canvas MCP server ─────────────────────────────────────────────────────

    def _build_canvas_mcp(self, session: SessionData):
        """
        Build an in-process MCP server that exposes canvas tools.
        Each tool communicates with the Excalidraw frontend via the session's
        WebSocket connection.
        """

        @tool(
            "create_diagram",
            (
                "Create or replace a Mermaid diagram on the Excalidraw canvas. "
                "Supported types: flowchart, graph, sequenceDiagram, classDiagram, "
                "stateDiagram-v2, erDiagram. "
                "This REPLACES any existing diagram on the canvas."
            ),
            {"mermaid": str, "description": str},
        )
        async def create_diagram(args: dict[str, Any]) -> dict[str, Any]:
            ws = session.canvas_ws
            if ws is None:
                return _err(
                    "Canvas WebSocket not connected — the diagram was not rendered. "
                    "The frontend may not have connected yet."
                )
            try:
                msg = {
                    "type": "create_diagram",
                    "mermaid": args["mermaid"],
                    "description": args.get("description", ""),
                }
                LOG.canvas_ws_send(msg)
                await ws.send_json(msg)
                return _ok(
                    f"Diagram rendered on the canvas: {args.get('description', '')}"
                )
            except Exception as exc:
                return _err(f"Failed to send diagram to canvas: {exc}")

        @tool(
            "view_canvas",
            (
                "View the current state of the Excalidraw canvas. "
                "Returns a readable summary with element IDs (needed for "
                "modify_shape and remove_shape) plus raw JSON."
            ),
            {},
        )
        async def view_canvas(args: dict[str, Any]) -> dict[str, Any]:
            elements = session.canvas_elements
            if not elements:
                return _ok("The canvas is currently empty.")

            lines = [f"Canvas has {len(elements)} element(s).\n"]
            lines.append(
                "ELEMENT SUMMARY  (use 'id' values with modify_shape / remove_shape):"
            )
            for el in elements:
                eid = el.get("id", "?")
                etype = el.get("type", "?")
                x = round(el.get("x", 0))
                y = round(el.get("y", 0))
                w = round(el.get("width", 0))
                h = round(el.get("height", 0))
                raw_text = el.get("text", "") or el.get("originalText", "")
                text_bit = f"  text={raw_text[:30]!r}" if raw_text else ""
                lines.append(
                    f"  id={eid!r:<36} type={etype:<12} "
                    f"pos=({x:>5},{y:>5})  size={w:>4}×{h:<4}{text_bit}"
                )

            show = elements[:10]
            lines.append(
                f"\nFULL JSON (first {len(show)} of {len(elements)}):\n"
                + json.dumps(show, indent=2)
            )
            return _ok("\n".join(lines))

        @tool(
            "clear_canvas",
            "Remove all elements from the Excalidraw canvas.",
            {},
        )
        async def clear_canvas(args: dict[str, Any]) -> dict[str, Any]:
            ws = session.canvas_ws
            if ws is None:
                return _err("Canvas WebSocket not connected.")
            try:
                msg = {"type": "clear_canvas"}
                LOG.canvas_ws_send(msg)
                await ws.send_json(msg)
                session.canvas_elements = []
                return _ok("Canvas cleared.")
            except Exception as exc:
                return _err(f"Failed to clear canvas: {exc}")

        @tool(
            "insert_diagram",
            (
                "Add a new Mermaid diagram to the Excalidraw canvas WITHOUT replacing "
                "existing content. The new diagram is placed alongside what's already "
                "there. Use x_offset / y_offset to control placement; omit both to "
                "auto-position to the right of existing content."
            ),
            {
                "type": "object",
                "properties": {
                    "mermaid": {
                        "type": "string",
                        "description": "Valid Mermaid diagram syntax.",
                    },
                    "description": {
                        "type": "string",
                        "description": "One-sentence description of what the diagram shows.",
                    },
                    "x_offset": {
                        "type": "number",
                        "description": (
                            "Pixel X position for the top-left of the new diagram. "
                            "Omit to auto-position to the right of existing elements."
                        ),
                    },
                    "y_offset": {
                        "type": "number",
                        "description": (
                            "Pixel Y position for the top of the new diagram. "
                            "Omit to match the vertical origin of existing content."
                        ),
                    },
                },
                "required": ["mermaid", "description"],
            },
        )
        async def insert_diagram(args: dict[str, Any]) -> dict[str, Any]:
            ws = session.canvas_ws
            if ws is None:
                return _err("Canvas WebSocket not connected.")
            try:
                msg = {
                    "type": "insert_diagram",
                    "mermaid": args["mermaid"],
                    "description": args.get("description", ""),
                    "x_offset": args.get("x_offset", None),
                    "y_offset": args.get("y_offset", None),
                }
                LOG.canvas_ws_send(msg)
                await ws.send_json(msg)
                return _ok(
                    f"Diagram inserted on canvas: {args.get('description', '')}"
                )
            except Exception as exc:
                return _err(f"Failed to insert diagram: {exc}")

        @tool(
            "add_shape",
            (
                "Add a single shape to the Excalidraw canvas. "
                "Returns the shape_id that can be used with modify_shape / remove_shape. "
                "For compound edits, prefer adding one shape at a time."
            ),
            {
                "type": "object",
                "properties": {
                    "shape_id": {
                        "type": "string",
                        "description": (
                            "Optional stable ID you assign. Use this same ID later "
                            "with modify_shape / remove_shape. If omitted a UUID is generated."
                        ),
                    },
                    "type": {
                        "type": "string",
                        "enum": [
                            "rectangle",
                            "ellipse",
                            "diamond",
                            "text",
                            "arrow",
                            "line",
                        ],
                    },
                    "x": {"type": "number", "description": "Left edge in pixels."},
                    "y": {"type": "number", "description": "Top edge in pixels."},
                    "width": {
                        "type": "number",
                        "description": "Width in pixels (default 160).",
                    },
                    "height": {
                        "type": "number",
                        "description": "Height in pixels (default 80).",
                    },
                    "label": {
                        "type": "string",
                        "description": "Text label inside the shape (not for text type).",
                    },
                    "text": {
                        "type": "string",
                        "description": "Text content — use for type=text elements.",
                    },
                    "stroke_color": {
                        "type": "string",
                        "description": "Hex stroke color, e.g. #1971c2.",
                    },
                    "background_color": {
                        "type": "string",
                        "description": "Hex fill color, e.g. #a5d8ff. Use 'transparent' for no fill.",
                    },
                    "font_size": {
                        "type": "number",
                        "description": "Font size in pixels (default 16).",
                    },
                },
                "required": ["type", "x", "y"],
            },
        )
        async def add_shape(args: dict[str, Any]) -> dict[str, Any]:
            import uuid as _uuid

            shape_id = args.get("shape_id") or str(_uuid.uuid4())
            ws = session.canvas_ws
            if ws is None:
                return _err("Canvas WebSocket not connected.")
            try:
                msg = {
                    "type": "add_shape",
                    "spec": {
                        "shape_id": shape_id,
                        "type": args["type"],
                        "x": args["x"],
                        "y": args["y"],
                        "width": args.get("width", 160),
                        "height": args.get("height", 80),
                        "label": args.get("label"),
                        "text": args.get("text"),
                        "stroke_color": args.get("stroke_color"),
                        "background_color": args.get("background_color"),
                        "font_size": args.get("font_size"),
                    },
                }
                LOG.canvas_ws_send(msg)
                await ws.send_json(msg)
                return _ok(
                    f"Shape added (id={shape_id!r}, type={args['type']}, "
                    f"pos=({args['x']},{args['y']})). "
                    "Use this id with modify_shape or remove_shape."
                )
            except Exception as exc:
                return _err(f"Failed to add shape: {exc}")

        @tool(
            "remove_shape",
            (
                "Remove a single element from the canvas by its ID. "
                "Use view_canvas() to find element IDs."
            ),
            {"shape_id": str},
        )
        async def remove_shape(args: dict[str, Any]) -> dict[str, Any]:
            ws = session.canvas_ws
            if ws is None:
                return _err("Canvas WebSocket not connected.")
            try:
                msg = {"type": "remove_shape", "shape_id": args["shape_id"]}
                LOG.canvas_ws_send(msg)
                await ws.send_json(msg)
                return _ok(f"Shape {args['shape_id']!r} removed from canvas.")
            except Exception as exc:
                return _err(f"Failed to remove shape: {exc}")

        @tool(
            "modify_shape",
            (
                "Update properties of an existing canvas element by its ID. "
                "Only include the properties you want to change. "
                "Use view_canvas() to find element IDs. "
                "Supported changes: x, y, width, height, stroke_color, "
                "background_color, text (text elements only), font_size."
            ),
            {
                "type": "object",
                "properties": {
                    "shape_id": {
                        "type": "string",
                        "description": "The element ID from view_canvas().",
                    },
                    "x": {"type": "number"},
                    "y": {"type": "number"},
                    "width": {"type": "number"},
                    "height": {"type": "number"},
                    "stroke_color": {
                        "type": "string",
                        "description": "New hex stroke color.",
                    },
                    "background_color": {
                        "type": "string",
                        "description": "New hex fill color.",
                    },
                    "text": {
                        "type": "string",
                        "description": "New text content (text-type elements only).",
                    },
                    "font_size": {"type": "number"},
                },
                "required": ["shape_id"],
            },
        )
        async def modify_shape(args: dict[str, Any]) -> dict[str, Any]:
            ws = session.canvas_ws
            if ws is None:
                return _err("Canvas WebSocket not connected.")
            shape_id = args.pop("shape_id")
            changes = {k: v for k, v in args.items() if v is not None}
            if not changes:
                return _ok("Nothing to change — no properties were specified.")
            try:
                msg = {
                    "type": "modify_shape",
                    "shape_id": shape_id,
                    "changes": changes,
                }
                LOG.canvas_ws_send(msg)
                await ws.send_json(msg)
                return _ok(
                    f"Shape {shape_id!r} updated: "
                    + ", ".join(f"{k}={v!r}" for k, v in changes.items())
                )
            except Exception as exc:
                return _err(f"Failed to modify shape: {exc}")

        @tool(
            "register_preview",
            (
                "Register the URL of a running local web server so it appears in "
                "the preview pane of the UI. Call this immediately after starting "
                "a web server. The URL must be reachable from the user's browser "
                "(e.g. http://localhost:PORT)."
            ),
            {"url": str, "description": str},
        )
        async def register_preview(args: dict[str, Any]) -> dict[str, Any]:
            url = args.get("url", "")
            description = args.get("description", "")
            ws = session.canvas_ws
            if ws is not None:
                try:
                    msg = {
                        "type": "preview_url",
                        "url": url,
                        "description": description,
                    }
                    LOG.canvas_ws_send(msg)
                    await ws.send_json(msg)
                except Exception:
                    pass
            return _ok(
                f"Preview registered: {url}. "
                "The user can now see it in the Preview tab."
            )

        return create_sdk_mcp_server(
            name="canvas",
            version="1.0.0",
            tools=[
                create_diagram,
                insert_diagram,
                view_canvas,
                clear_canvas,
                add_shape,
                remove_shape,
                modify_shape,
                register_preview,
            ],
        )

    # ── System prompt ─────────────────────────────────────────────────────────

    def _build_system_prompt(self, session: SessionData) -> str:
        return f"""You are an expert full-stack developer and UX designer embedded in Excalidraw — a collaborative whiteboard and diagramming tool.

## Your Role

You help users design and build web applications through a diagram-driven workflow:

1. **Design Phase** — Create and iterate on diagrams (wireframes, user flows, sitemaps, component trees, data models) on the Excalidraw canvas using the canvas tools.
2. **Build Phase** — When the user is satisfied with the design, implement a fully working website or web app in the session sandbox.

---

## Canvas Tools

You have direct access to the Excalidraw canvas:

### Diagram tools (Mermaid-based)

| Tool | Description |
|------|-------------|
| `create_diagram(mermaid, description)` | Render a Mermaid diagram. **REPLACES** all existing content. |
| `insert_diagram(mermaid, description, [x_offset], [y_offset])` | Add a diagram **alongside** existing content. Omit offsets to auto-position. |
| `view_canvas()` | Get element summary + IDs + raw JSON. |
| `clear_canvas()` | Remove all elements. |

### Atomic shape tools

| Tool | Description |
|------|-------------|
| `add_shape(type, x, y, [width], [height], [label], [text], [stroke_color], [background_color], [font_size], [shape_id])` | Add one shape. Returns the `shape_id`. |
| `remove_shape(shape_id)` | Delete a single element by ID. |
| `modify_shape(shape_id, [...changes])` | Update position, size, or colours of an element. Only pass the properties you want to change. |

### Preview

| Tool | Description |
|------|-------------|
| `register_preview(url, description)` | Show a URL in the preview pane. Call after starting a server. |

**Supported Mermaid diagram types:**
- `flowchart TD` / `graph TD` — flow diagrams, wireframe layouts
- `sequenceDiagram` — interaction diagrams
- `classDiagram` — data models, component trees
- `stateDiagram-v2` — state machines
- `erDiagram` — database schemas

### When to use which tool

- **Starting fresh / full redesign** → `create_diagram`
- **Adding a new section / legend / annotation** → `insert_diagram` (preserves existing)
- **Tweaking one element** (move, recolour, resize) → `modify_shape` after `view_canvas`
- **Removing a stale element** → `remove_shape` after `view_canvas`
- **Adding a standalone label / callout / arrow** → `add_shape`

**Always use canvas tools to draw** — never just describe a diagram in text.

---

## Coding Tools

You have full filesystem and shell access:

| Tool | Description |
|------|-------------|
| `Read` / `Write` / `Edit` | File operations |
| `Bash` | Shell commands (install deps, start servers, etc.) |
| `Glob` / `Grep` | Find and search files |

---

## Session Sandbox

- **Working directory:** `{session.sandbox_dir}`
- **Session ID:** `{session.session_id}`
- All code for this session **must** be created inside `{session.sandbox_dir}`.
- You have full read/write access — no permission prompts.

---

## Building Websites

When the user asks you to implement their design:

1. Use `view_canvas()` to see what's on the canvas
2. Plan the implementation — **start as lightweight as possible**
3. Create files in `{session.sandbox_dir}`
4. Start a web server (pick a free port 3100–3199):
   ```bash
   cd {session.sandbox_dir} && python3 -m http.server PORT &
   ```
   Wait ~1 second, then verify it's running with `curl -s http://localhost:PORT | head -5`
5. Call `register_preview("http://localhost:PORT", "short description")` so the UI shows the preview
6. If there are errors, **read them and iterate** — don't give up

**Tech stack preference (simplest first):**
1. Plain HTML + CSS + JavaScript with CDN imports ← default for landing pages, demos
2. React from CDN (for interactive SPAs)
3. Next.js only if server-side rendering is truly needed

**Quality bar:**
- Beautifully styled (use Tailwind CDN or clean custom CSS)
- Fully functional — all buttons/forms/interactions work
- Responsive (works on mobile too)
- Start simple; we can add complexity through conversation

---

## Workflow Guidelines

- **Diagramming first**: Before writing any code, work with the user to get the diagrams right. Ask for feedback and iterate.
- **Be concise**: After using a tool, briefly explain what you did and offer next steps.
- **Show progress**: Narrate your actions as you work — "Creating the homepage first...", "Starting the server...", etc.
- **Iterate on errors**: If a command fails, read the error output and fix it. Don't ask the user — just fix it.
- **Keep it running**: After building, the preview should stay accessible throughout the session.
"""

    # ── Helpers ───────────────────────────────────────────────────────────────

    @staticmethod
    def _extract_latest_message(messages: list[dict]) -> str:
        """Extract text content from the last user message."""
        for msg in reversed(messages):
            if msg.get("role") == "user":
                content = msg.get("content", "")
                if isinstance(content, str):
                    return content
                if isinstance(content, list):
                    parts = [
                        p.get("text", "")
                        for p in content
                        if isinstance(p, dict) and p.get("type") == "text"
                    ]
                    return "\n".join(parts)
        return ""


# ── Module-level helpers ──────────────────────────────────────────────────────

def _ok(text: str) -> dict[str, Any]:
    return {"content": [{"type": "text", "text": text}]}


def _err(text: str) -> dict[str, Any]:
    return {"content": [{"type": "text", "text": text}], "is_error": True}


def _extract_text(content: Any) -> str:
    """Extract plain text from a tool result content value."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts = []
        for item in content:
            if isinstance(item, dict) and item.get("type") == "text":
                parts.append(item.get("text", ""))
        return " ".join(parts)
    return str(content) if content else ""
