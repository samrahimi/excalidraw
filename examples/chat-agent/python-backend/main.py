"""
FastAPI backend for the Excalidraw Chat Agent.

Provides:
  POST /api/chat          — streams agent responses as SSE
  WS   /ws/canvas/{sid}  — bidirectional WebSocket for canvas tool commands
  GET  /health            — health check
"""

from __future__ import annotations

import json
import os

import uvicorn
from dotenv import load_dotenv
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from agent import AgentManager
from log import LOG

# Load .env before anything else
load_dotenv()

# ── App ──────────────────────────────────────────────────────────────────────
app = FastAPI(title="Excalidraw Chat Agent Backend")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

agent_manager = AgentManager()


# ── Pydantic request model ────────────────────────────────────────────────────
class ChatRequest(BaseModel):
    messages: list[dict]
    canvas_elements: list = []
    session_id: str


# ── WebSocket endpoint ────────────────────────────────────────────────────────
@app.websocket("/ws/canvas/{session_id}")
async def canvas_websocket(websocket: WebSocket, session_id: str):
    """
    Bidirectional canvas bridge.

    Frontend → backend:
      { type: "canvas_state", elements: [...] }
      { type: "ping" }

    Backend → frontend (from MCP tool handlers):
      { type: "create_diagram", mermaid: "...", description: "..." }
      { type: "clear_canvas" }
      { type: "preview_url", url: "...", description: "..." }
      { type: "pong" }
    """
    await websocket.accept()
    LOG.ws_connect(session_id)
    agent_manager.register_canvas_ws(session_id, websocket)
    try:
        while True:
            data = await websocket.receive_json()
            msg_type = data.get("type")
            if msg_type == "canvas_state":
                agent_manager.update_canvas_state(
                    session_id, data.get("elements", [])
                )
            elif msg_type == "ping":
                await websocket.send_json({"type": "pong"})
    except WebSocketDisconnect:
        LOG.ws_disconnect(session_id)
        agent_manager.unregister_canvas_ws(session_id, websocket)
    except Exception:
        LOG.ws_disconnect(session_id)
        agent_manager.unregister_canvas_ws(session_id, websocket)


# ── Chat / SSE endpoint ───────────────────────────────────────────────────────
@app.post("/api/chat")
async def chat_endpoint(request: ChatRequest):
    """Stream agent events to the browser as Server-Sent Events."""
    LOG.http_chat(request.session_id)

    async def stream():
        try:
            async for event in agent_manager.run(
                session_id=request.session_id,
                messages=request.messages,
                canvas_elements=request.canvas_elements,
            ):
                yield f"data: {json.dumps(event)}\n\n"
        except Exception as exc:
            yield f"data: {json.dumps({'type': 'error', 'message': str(exc)})}\n\n"
        finally:
            yield f"data: {json.dumps({'type': 'done'})}\n\n"

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )


# ── Health check ──────────────────────────────────────────────────────────────
@app.get("/health")
async def health():
    return {"status": "ok", "sessions": len(agent_manager.sessions)}


# ── Entry point ───────────────────────────────────────────────────────────────
if __name__ == "__main__":
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True, log_level="info")
