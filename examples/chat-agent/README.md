# Excalidraw Chat Agent

A full-stack **idea → diagram → code** application. Describe what you want to build in the chat sidebar; the AI draws it on the Excalidraw canvas in real time. Refine through conversation or by hand, then generate a working HTML app with one click.

Built with **Next.js 15**, **Excalidraw 0.18**, and **Claude Opus 4.6** via OpenRouter.

---

## What it looks like

```
┌─────────────────────────────────────────────────┬─────────────────────┐
│                  Canvas Panel                   │    Chat Sidebar     │
│                                                 │                     │
│  [ Diagram ] [ Preview ]      [Generate Code]   │  ┌───────────────┐  │
│ ─────────────────────────────────────────────   │  │  conversation │  │
│                                                 │  │  messages     │  │
│            Excalidraw editor                    │  │  ...          │  │
│       (live-updated by the AI; also              │  ├───────────────┤  │
│        fully editable by the user)              │  │  text input   │  │
│                                                 │  └───────────────┘  │
└─────────────────────────────────────────────────┴─────────────────────┘
```

---

## Quick start

```bash
cd examples/chat-agent
cp .env .env.local            # add your key: OPENROUTER_API_KEY=sk-or-v1-…
npm install
npm run dev                   # → http://localhost:3000
```

> **Prerequisites**: Node 18+, an [OpenRouter](https://openrouter.ai) account.

### Environment variables

| Variable | Required | Description |
|---|---|---|
| `OPENROUTER_API_KEY` | ✅ | Your OpenRouter API key |

---

## Project layout

```
examples/chat-agent/
├── src/
│   ├── app/
│   │   ├── layout.tsx              # HTML shell, Tailwind globals
│   │   ├── page.tsx                # Server Component root; mounts ClientRoot
│   │   └── api/
│   │       └── chat/
│   │           └── route.ts        # POST /api/chat  ← all AI logic lives here
│   ├── components/
│   │   ├── ClientRoot.tsx          # "use client" boundary; dynamic-imports ChatAgentApp
│   │   ├── ChatAgentApp.tsx        # Top-level orchestrator; owns all shared state
│   │   ├── CanvasPanel.tsx         # Diagram / Preview tabs + Generate Code button
│   │   ├── ExcalidrawCanvas.tsx    # Thin wrapper around <Excalidraw />
│   │   ├── ChatPanel.tsx           # Message list + text input
│   │   └── ChatMessage.tsx         # Single message bubble (markdown, tool progress)
│   └── types/
│       └── index.ts                # Shared TS types (Message, StreamEvent, …)
├── package.json                    # Standalone npm project (not a yarn workspace)
├── next.config.ts
└── .env                            # Committed placeholder (no real key)
```

---

## Architecture

### Why this app is a standalone npm project

The Excalidraw repository is a Yarn workspace monorepo whose root uses **React 19**. `@excalidraw/excalidraw@0.17.x` was built against React 17/18 and uses internal React APIs (`__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED.ReactCurrentDispatcher`) that React 19 removed.

To avoid the conflict, `chat-agent` is **excluded from the Yarn workspace** (the root `package.json` lists only `examples/with-nextjs` and `examples/with-script-in-browser` explicitly). It manages its own `package-lock.json` and `node_modules` via plain `npm`. This gives it a completely isolated dependency tree and lets it use `@excalidraw/excalidraw@0.18.0`, the first release with React 19 peer-dependency support.

### Next.js rendering boundary

Next.js 15 App Router defaults to Server Components. Excalidraw is a purely browser-side library — it uses canvas, ResizeObserver, and other browser-only APIs. Mounting it in a Server Component (even with SSR disabled) triggers errors.

The solution is a **two-layer boundary**:

```
page.tsx              (Server Component)
  └─ ClientRoot.tsx   ("use client" — required for dynamic() with ssr:false)
       └─ ChatAgentApp  (dynamic import, ssr: false — never touches the server)
            └─ CanvasPanel
                 └─ ExcalidrawCanvas  (dynamic import, ssr: false)
```

- `page.tsx` stays a Server Component so the HTML shell is pre-rendered.
- `ClientRoot.tsx` is the minimal `"use client"` wrapper that Next.js 15 requires before `dynamic(..., { ssr: false })` is allowed.
- `ChatAgentApp` and `ExcalidrawCanvas` are never server-rendered; they load only in the browser.

### State ownership

All mutable state lives in `ChatAgentApp`. Child components receive only what they need:

| State | Where | Why |
|---|---|---|
| `messages[]` | `ChatAgentApp` useState | Chat history for display and for building API payloads |
| `canvasElementsRef` | `ChatAgentApp` useRef | Updated on every canvas change without re-rendering; included in every API call |
| `excalidrawAPI` | `ChatAgentApp` useRef | Imperative handle to call `updateScene`, `getSceneElements`, etc. |
| `activeTab` | `ChatAgentApp` useState | Switches CanvasPanel between Diagram and Preview |
| `htmlPreview` | `ChatAgentApp` useState | The last HTML string generated by the AI |

### Tab rendering strategy

The Diagram and Preview panels are **always mounted** in the DOM, layered with `absolute inset-0` and toggled via `hidden`/`block` CSS classes. This preserves Excalidraw's internal state when the user switches tabs — if the Excalidraw component were unmounted, its undo history and camera position would be lost.

---

## Backend: `POST /api/chat`

The API route (`src/app/api/chat/route.ts`) runs entirely on the server (Node.js Edge-compatible runtime). It:

1. Receives `{ messages, canvasElements }` as JSON.
2. Builds a **system prompt** that includes the current canvas element count and, if there are ≤ 15 elements, their full JSON — so the AI can reference what is already drawn.
3. Opens a **streaming chat completion** on OpenRouter with two tools defined.
4. Runs a **multi-turn tool-calling loop** (up to 6 iterations):
   - Text deltas are forwarded to the client immediately as they arrive.
   - Tool-call argument fragments are accumulated across chunks, then dispatched as structured SSE events once the stream closes.
   - Tool results (`{ success: true }`) are appended to the message list and the loop continues, letting the model write a follow-up reply after calling a tool.
5. Returns a `ReadableStream` with `Content-Type: text/event-stream` immediately, before any AI tokens arrive, so the browser can start rendering text in real time.

### SSE event types

| Event | Payload | Client action |
|---|---|---|
| `text` | `{ content: string }` | Append to the streaming assistant message bubble |
| `diagram` | `{ mermaid, description, toolCallId }` | Convert Mermaid → Excalidraw elements, call `updateScene` |
| `code` | `{ html, description, toolCallId }` | Set `htmlPreview` state, switch to Preview tab |
| `warning` | `{ message }` | Add a system message in the chat |
| `done` | — | Mark assistant message as finished |
| `error` | `{ message }` | Show error in chat, stop streaming |

### The two tools

**`generate_diagram`**
- Input: `mermaid_syntax` (string) + `description` (string).
- The server emits a `diagram` SSE event; the client does the conversion (browser-only).
- Supported Mermaid diagram types: `flowchart`, `sequenceDiagram`, `classDiagram`, `stateDiagram-v2`, `erDiagram`, `gantt`, `pie`.

**`generate_code`**
- Input: `html` (complete `<!DOCTYPE html>` document) + `description`.
- The server emits a `code` SSE event; the client sets the iframe `srcDoc`.
- All dependencies must be from CDN — the generated app must run without a build step.

---

## Frontend: Excalidraw integration

### Package versions

| Package | Version | Notes |
|---|---|---|
| `@excalidraw/excalidraw` | `0.18.0` | First release supporting React 19; ESM, ships separate `index.css` |
| `@excalidraw/mermaid-to-excalidraw` | `2.0.0` | Matching release; returns `ExcalidrawElementSkeleton[]` |

### Mounting Excalidraw

`ExcalidrawCanvas.tsx` is the only file that imports from `@excalidraw/excalidraw`:

```tsx
import { Excalidraw } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";   // required in 0.18+; was bundled in 0.17
```

It exposes two props to its parent: `onAPIReady` (receives the imperative API handle) and `onChange` (fires on every canvas mutation). Both are wrapped in refs so they are always fresh without causing re-renders.

### Acquiring the imperative API

```tsx
<Excalidraw
  excalidrawAPI={(api) => onAPIReadyRef.current(api)}
  ...
/>
```

`ChatAgentApp` stores the handle in `excalidrawAPI.current`. All programmatic canvas operations (`updateScene`, `getSceneElements`, `getFiles`, `addFiles`, `scrollToContent`) go through this ref.

### Mermaid → canvas (the conversion pipeline)

When the API route emits a `diagram` event, `ChatAgentApp` calls:

```
parseMermaidToExcalidraw(mermaidSyntax)   // @excalidraw/mermaid-to-excalidraw
  → { elements: ExcalidrawElementSkeleton[], files? }

convertToExcalidrawElements(skeletonElements)  // @excalidraw/excalidraw
  → ExcalidrawElement[]

excalidrawAPI.current.updateScene({ elements })
excalidrawAPI.current.addFiles(Object.values(files))   // if any (e.g. embedded images)
excalidrawAPI.current.scrollToContent()
```

Both imports are **dynamic** (`await import(...)`) so they are never evaluated on the server. If conversion fails, a system message is shown and the failed Mermaid is stored in `pendingRetryRef`. After the current stream ends, the agent automatically sends a follow-up message asking the model to fix the syntax and try again (one retry per turn).

### Font loading

Excalidraw 0.18.0 uses a default CDN fallback for its font files (`Virgil`, `Cascadia`, etc.). When `window.EXCALIDRAW_ASSET_PATH` is not set, it loads from:

```
https://unpkg.com/@excalidraw/excalidraw@0.18.0/dist/prod/fonts/
```

No asset copying or setup script is needed. The app works offline only if the browser has previously cached these fonts.

### Canvas → screenshot (Generate Code)

When the user clicks **Generate Code**, `ChatAgentApp`:

1. Calls `exportToBlob` from `@excalidraw/excalidraw` with the current elements, appState, and files.
2. Converts the `Blob` to a base64 data URL via `FileReader`.
3. Sends the data URL as an `image_url` content part alongside the text prompt in the next API call.

The model sees the canvas as a PNG image and generates a matching HTML application. The `canvasActions.export` option in `UIOptions` must be `{ saveFileToDisk: true }` (an object), not the boolean `true` — an API change in 0.18.0.

---

## Extending the app

### Add a tool

1. Add a new entry to `TOOLS` in `src/app/api/chat/route.ts`.
2. Handle the new tool name in the `if/else` block inside `runChatLoop`.
3. Add a new event variant to `StreamEvent` in `src/types/index.ts`.
4. Handle the new event type in the `switch` in `ChatAgentApp.tsx`.

### Change the model

```ts
// src/app/api/chat/route.ts
const MODEL = "anthropic/claude-sonnet-4-5-20250929";  // faster / cheaper
```

Any OpenRouter model that supports tool calling works.

### Persist canvas state

Excalidraw provides `serializeAsJSON()` and `loadSceneOrLibraryData()` utilities. Swap the in-memory `canvasElementsRef` for `localStorage` or a database call to persist sessions across page reloads.

### Add collaboration

Pass `isCollaborating` and `collaborators` props to `<Excalidraw />` and connect a WebSocket server (e.g. [y-websocket](https://github.com/yjs/y-websocket)) for real-time multi-user editing.

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `ReactCurrentDispatcher` error | Excalidraw version incompatible with Next.js 15's vendored React 19 | Use `@excalidraw/excalidraw@0.18.0`+ (already done) |
| `Cannot create property 'saveFileToDisk' on boolean` | `canvasActions.export: true` — API changed in 0.18 | Use `export: { saveFileToDisk: true }` |
| Fonts not loading | No network / unpkg blocked | Set `window.EXCALIDRAW_ASSET_PATH` to a self-hosted fonts URL |
| `OPENROUTER_API_KEY` not set | Missing env var | Create `.env.local` with your key |
| Mermaid conversion fails | Invalid syntax from model | Agent auto-retries once; try a simpler diagram description |
| Blank Preview tab | No code generated yet | Click **Generate Code** or ask the AI to build the app |
| `routes-manifest.json` not found | Interrupted build left `.next/` in broken state | `rm -rf .next && npm run build` |
