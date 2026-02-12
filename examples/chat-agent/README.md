# Excalidraw Chat Agent

A full-stack **idea → diagram → code** application. Describe what you want to build in the chat sidebar; Claude draws diagrams on the Excalidraw canvas in real time, then writes and runs a complete web application in a sandboxed directory. Refine through conversation at any point.

Built with **Next.js 15**, **Excalidraw 0.18**, **FastAPI**, and **Claude Opus 4.6** via the [Claude Agent SDK](https://github.com/anthropics/claude-agent-sdk).

---

## What it looks like

```
┌─────────────────────────────────────────────────┬─────────────────────┐
│                  Canvas Panel                   │    Chat Sidebar     │
│                                                 │                     │
│  [ Diagram ] [ Preview ]      [Generate Code]   │  ┌───────────────┐  │
│ ─────────────────────────────────────────────   │  │ 💭 thinking…  │  │
│                                                 │  │ ⚙ Write       │  │
│            Excalidraw editor                    │  │   index.html  │  │
│       (live-updated by Claude; also             │  │ ─────────────  │  │
│        fully editable by the user)              │  │ Response text │  │
│                                                 │  ├───────────────┤  │
│ Preview tab: embedded iframe of the             │  │  text input   │  │
│ running web server (localhost:31xx)             │  └───────────────┘  │
└─────────────────────────────────────────────────┴─────────────────────┘
```

Chat messages show **thinking, tool calls, and text interleaved in the exact order they were received**, streamed live as Claude works.

---

## Quick start

```bash
cd examples/chat-agent

# 1. Add your Anthropic API key
echo "ANTHROPIC_API_KEY=sk-ant-..." > python-backend/.env

# 2. Start everything (installs deps on first run)
chmod +x start.sh
./start.sh
```

Open **http://localhost:3000**.

> **Prerequisites**: Node 18+, Python 3.10+, an [Anthropic API key](https://console.anthropic.com).
> The script also installs the `claude` CLI via npm if it isn't already present.

### Manual start (two terminals)

```bash
# Terminal 1 — Python backend
cd python-backend
python3 -m venv venv && source venv/bin/activate
pip install -r requirements.txt
cp .env.example .env          # or create .env with ANTHROPIC_API_KEY=...
python main.py                 # → http://localhost:8000

# Terminal 2 — Next.js frontend
npm install
npm run dev                    # → http://localhost:3000
```

### Environment variables

| Variable | Where | Required | Description |
|---|---|---|---|
| `ANTHROPIC_API_KEY` | `python-backend/.env` | ✅ | Anthropic API key |
| `PYTHON_BACKEND_URL` | Next.js `.env.local` | optional | Override backend URL (default: `http://localhost:8000`) |
| `PYTHON_WS_URL` | Next.js `.env.local` | optional | Override WebSocket URL (default: `ws://localhost:8000`) |
| `NO_COLOR` | shell | optional | Set to `1` to disable ANSI colours in backend terminal output |

---

## Project layout

```
examples/chat-agent/
├── start.sh                        # One-command launcher (backend + frontend)
│
├── python-backend/                 # FastAPI + Claude Agent SDK
│   ├── main.py                     # FastAPI app: POST /api/chat, WS /ws/canvas/{sid}
│   ├── agent.py                    # AgentManager: session state, MCP tools, SSE streaming
│   ├── log.py                      # ANSI-coloured terminal logger (AgentLogger singleton)
│   └── requirements.txt            # fastapi, uvicorn, claude-agent-sdk, python-dotenv
│
└── src/                            # Next.js 15 frontend
    ├── app/
    │   ├── layout.tsx              # HTML shell, Tailwind globals
    │   ├── page.tsx                # Server Component root; mounts ClientRoot
    │   ├── globals.css             # Tailwind base + streaming cursor + markdown prose
    │   └── api/chat/route.ts       # Thin SSE proxy → Python backend
    ├── components/
    │   ├── ClientRoot.tsx          # "use client" boundary; dynamic-imports ChatAgentApp
    │   ├── ChatAgentApp.tsx        # Top-level orchestrator; owns all shared state
    │   ├── CanvasPanel.tsx         # Diagram / Preview tabs + Generate Code button
    │   ├── ExcalidrawCanvas.tsx    # Thin wrapper around <Excalidraw />
    │   ├── ChatPanel.tsx           # Scrolling message list + text input
    │   └── ChatMessage.tsx         # Single message: ordered blocks (text/thinking/tool)
    └── types/
        └── index.ts                # Shared TS types: Message, MessageBlock, StreamEvent, …
```

---

## Architecture

### Overview

```
Browser                      Next.js (3000)          Python FastAPI (8000)
  │                               │                         │
  │── POST /api/chat ─────────────▶── proxy ───────────────▶│
  │◀── SSE stream ────────────────◀── pipe ────────────────◀│
  │                               │                         │
  │── WS /ws/canvas/{sid} ────────────────────────────────▶│
  │◀── canvas commands ───────────────────────────────────◀│
```

There are **two persistent connections per browser session**:

1. **POST /api/chat (SSE)** — initiated on each user message; streams agent events until the turn is complete. Next.js is a transparent proxy; all AI logic runs in Python.
2. **WebSocket /ws/canvas/{sid}** — always-on bidirectional channel. The browser sends canvas state snapshots; the Python backend sends canvas commands (draw diagram, add shape, etc.) back in real time as Claude calls MCP tools.

### Python backend

#### `AgentManager` (`agent.py`)

Manages per-session state and runs Claude via the Agent SDK.

**Session state** (`SessionData`):
| Field | Type | Purpose |
|---|---|---|
| `session_id` | `str` | Browser-generated UUID |
| `sandbox_dir` | `Path` | `/tmp/excalidraw-agent-{sid}` — all agent file work lives here |
| `canvas_elements` | `list` | Latest canvas state, updated by WebSocket messages |
| `canvas_ws` | `WebSocket \| None` | Active WebSocket to the frontend |
| `claude_session_id` | `str \| None` | CLI session ID from `ResultMessage`; used with `resume=` on subsequent turns |
| `lock` | `asyncio.Lock` | Prevents concurrent queries on the same session |

**Why a fresh `ClaudeSDKClient` per request:**
`ClaudeSDKClient` binds its internal anyio task group to the anyio context of the `connect()` call. FastAPI creates a new async context per HTTP request, so reusing a client across requests leaves the background reader task orphaned, causing the second turn to hang. Creating a new client per request and passing `resume=claude_session_id` to reload history from disk is the correct pattern.

**Streaming response handler** (`_stream_response`):

The SDK yields three message types:

| Type | Handled as |
|---|---|
| `StreamEvent` (raw API event) | `content_block_start` type=tool_use → `tool_start` SSE; `input_json_delta` → `input_fragment` SSE (real-time JSON); `text_delta` → `text` SSE; `thinking_delta` → `thinking` SSE |
| `AssistantMessage` | Emits `tool_use` SSE with complete parsed input; `tool_result` SSE with result |
| `ResultMessage` | Saves `session_id` to `SessionData.claude_session_id` for next turn |

#### MCP canvas tools

Eight tools are exposed to Claude via an in-process MCP server (`create_sdk_mcp_server`). Each tool sends a JSON command over the session WebSocket to the Excalidraw frontend:

| Tool | WebSocket message | What it does |
|---|---|---|
| `create_diagram(mermaid, description)` | `create_diagram` | Render Mermaid diagram, **replacing** all existing content |
| `insert_diagram(mermaid, description, [x_offset], [y_offset])` | `insert_diagram` | Append a diagram alongside existing content |
| `view_canvas()` | — | Returns element summary + IDs + raw JSON (no WS message) |
| `clear_canvas()` | `clear_canvas` | Remove all elements |
| `add_shape(type, x, y, …)` | `add_shape` | Add a single shape with agent-assigned stable ID |
| `remove_shape(shape_id)` | `remove_shape` | Delete one element by ID |
| `modify_shape(shape_id, …changes)` | `modify_shape` | Update position/size/colour of one element |
| `register_preview(url, description)` | `preview_url` | Show a running server in the Preview tab |

Claude also has full access to built-in Claude Code tools: `Read`, `Write`, `Edit`, `Bash`, `Glob`, `Grep` — all scoped to the session sandbox directory.

#### Terminal logger (`log.py`)

`LOG` is a module-level `AgentLogger` singleton. It writes ANSI-coloured output to stdout in real time as Claude works:

```
══════════════════════════════════════════════
 NEW SESSION  abc123   14:32:01

 USER ▶
   Build me a landing page for a coffee shop

 THINK  (dim) It sounds like they want a...

 TOOL ▷  Write  id=toolu_01...
         {"file_path": "/tmp/excalidraw-agent-.../index.html",
          "content": "<!DOCTYPE html>...

 RESULT ◀  id=toolu_01...
         File written successfully

 DONE ✓  14:32:18
────────────────────────────────────────────
```

The logger tracks a `_streaming` state (`"text" | "thinking" | "input" | None`) so block headers print once and content streams character-by-character.

### Next.js frontend

#### Rendering boundary

```
page.tsx              (Server Component — pre-rendered HTML shell)
  └─ ClientRoot.tsx   ("use client" — required before dynamic() with ssr:false)
       └─ ChatAgentApp  (dynamic import, ssr: false)
            ├─ CanvasPanel
            │    └─ ExcalidrawCanvas  (dynamic import, ssr: false)
            └─ ChatPanel
                 └─ ChatMessage (×N)
```

#### State ownership (`ChatAgentApp`)

| State | Type | Purpose |
|---|---|---|
| `messages` | `Message[]` | Full chat history for display |
| `isStreaming` | `bool` | Disables input while a turn is in flight |
| `activeTab` | `"diagram" \| "preview"` | Switches CanvasPanel tabs |
| `previewUrl` | `string` | URL set by `register_preview` tool |
| `wsStatus` | `"connecting" \| "connected" \| "disconnected"` | WebSocket indicator |
| `canvasElementsRef` | `ref` | Latest Excalidraw elements (ref avoids re-renders) |
| `excalidrawAPI` | `ref` | Imperative handle: `updateScene`, `getSceneElements`, etc. |
| `sessionIdRef` | `ref` | Stable UUID for the lifetime of this page load |

#### Message model

Each assistant message stores an ordered `blocks: MessageBlock[]` array instead of separate `content`/`thinking`/`toolUses` fields. This preserves the arrival order so text, thinking, and tool calls render interleaved exactly as Claude produced them.

```typescript
type MessageBlock =
  | { type: "text";     content: string }
  | { type: "thinking"; content: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown>;
      inputFragment?: string;   // raw JSON building up while input streams
      result?: string;          // populated when tool_result arrives
      isError?: boolean; }
```

#### SSE event flow

```
backend                        ChatAgentApp state update
─────────────────────────────────────────────────────────
tool_start  {id, name}     →  append tool_use block (spinner, no input yet)
input_fragment {id, frag}  →  extend block.inputFragment (streaming JSON preview)
tool_use    {id, input}    →  patch block: set .input, clear .inputFragment
tool_result {id, result}   →  patch block: set .result / .isError (spinner → ✓/✗)
text        {content}      →  extend last text block or append new one
thinking    {content}      →  extend last thinking block or append new one
done                       →  set isStreaming = false
```

#### ChatMessage rendering

`ChatMessage` renders assistant messages by mapping `blocks` in order:
- **text block** — white rounded bubble with `react-markdown` + `remark-gfm` (headings, lists, tables, code blocks, GFM extensions). Streaming cursor appears after the last rendered element via `.streaming-cursor-block > *:last-child::after`.
- **thinking block** — collapsible purple "Thought process" pill with spinner while streaming.
- **tool_use block** — sky/emerald/red pill showing tool name, streaming JSON input preview while `inputFragment` is set, result snippet once done.

### Mermaid → canvas pipeline

When the frontend receives a `create_diagram` or `insert_diagram` WebSocket message:

```
parseMermaidToExcalidraw(mermaid)     // @excalidraw/mermaid-to-excalidraw
  → { elements: ExcalidrawElementSkeleton[], files? }

convertToExcalidrawElements(skeletons)  // @excalidraw/excalidraw
  → ExcalidrawElement[]

excalidrawAPI.current.updateScene({ elements })
excalidrawAPI.current.scrollToContent()
```

For `insert_diagram`, the new elements are translated so their top-left corner starts at `(x_offset, y_offset)`, defaulting to the right of existing content.

### API proxy route

`src/app/api/chat/route.ts` is a thin passthrough. It forwards the POST body to `PYTHON_BACKEND_URL/api/chat` and pipes the SSE response unchanged. If the Python backend is unreachable it returns a structured SSE error event so the UI displays it gracefully.

---

## How a full turn works

1. User types a message; browser POSTs `{ messages, canvas_elements, session_id }` to `/api/chat`.
2. Next.js proxies to Python; `AgentManager.run()` acquires the session lock.
3. Python builds a fresh `ClaudeSDKClient` with the session's sandbox as `cwd`, passes `resume=claude_session_id` if this is a follow-up turn.
4. `client.query(latest_user_message)` starts the turn; `receive_response()` yields events.
5. As Claude streams:
   - Text and thinking deltas → SSE to browser → append to `blocks[]` in real time.
   - `content_block_start` (tool_use) → `tool_start` SSE → new spinner block in chat.
   - `input_json_delta` → `input_fragment` SSE → streaming JSON preview in block.
   - When a canvas MCP tool fires → WebSocket message to browser → Excalidraw updates live.
6. `AssistantMessage` arrives with complete tool input/results → `tool_use` + `tool_result` SSE → block finalised (spinner → ✓/✗).
7. `ResultMessage` → `claude_session_id` saved → `done` SSE → frontend stops streaming.
8. Claude's CLI session persists on disk; next turn resumes with full history.

---

## Extending the app

### Add a canvas tool

1. Add a `@tool`-decorated async function inside `_build_canvas_mcp` in `agent.py`.
2. Send a JSON message over `session.canvas_ws` and call `LOG.canvas_ws_send(msg)`.
3. Register it in the `create_sdk_mcp_server(tools=[...])` list.
4. Add the tool name to `allowed_tools` in `_run_session`.
5. Handle the new message type in `ws.onmessage` in `ChatAgentApp.tsx`.
6. Add the new type to `CanvasWsServerMessage` in `src/types/index.ts`.

### Add a new SSE event type

1. Yield `{"type": "my_event", ...}` from `_stream_response` in `agent.py`.
2. Add the variant to `StreamEvent` in `src/types/index.ts`.
3. Handle `case "my_event":` in the `for await` loop in `ChatAgentApp.tsx`.

### Change the model

```python
# agent.py — in _run_session options_kwargs
model="claude-sonnet-4-5-20250929",   # faster / cheaper
```

### Persist sessions across restarts

Replace the in-memory `sessions: dict[str, SessionData]` in `AgentManager` with a persistent store (Redis, SQLite). The `claude_session_id` string is the only value needed to resume a Claude CLI conversation; everything else is reconstructable.

### Self-host without the Claude CLI

The Agent SDK spawns the `claude` CLI as a subprocess. To remove that dependency, replace `ClaudeSDKClient` with direct Anthropic API calls using the `anthropic` Python SDK, implementing the same streaming event loop.

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| "Python backend is not running" in chat | Backend not started | Run `./start.sh` or start `python main.py` manually |
| Second message hangs, nothing logged | Stale `ClaudeSDKClient` (anyio context mismatch) | Ensure `agent.py` creates a fresh client per request (this is the current implementation) |
| `claude: command not found` | Claude CLI not installed | `npm install -g @anthropic-ai/claude-code` (done automatically by `start.sh`) |
| Mermaid diagram not rendering | Invalid syntax | Ask Claude to simplify or re-draw; `view_canvas` and `clear_canvas` tools help |
| Preview tab blank | No server started by agent | Ask Claude to start a server and call `register_preview` |
| Canvas WebSocket disconnects | 30s idle timeout on some proxies | Built-in ping/pong every 30 s keeps it alive |
| `ReactCurrentDispatcher` error | Wrong Excalidraw version with React 19 | Use `@excalidraw/excalidraw@0.18.0`+ (already done) |
| Fonts not loading | unpkg blocked or offline | Set `window.EXCALIDRAW_ASSET_PATH` to a self-hosted fonts URL |
