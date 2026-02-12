/**
 * /api/chat — proxy to the Python FastAPI backend.
 *
 * The Python backend runs on PYTHON_BACKEND_URL (default: http://localhost:8000)
 * and streams Server-Sent Events back to the browser.  This route simply
 * forwards the POST body and pipes the response stream through unchanged.
 */

import type { NextRequest } from "next/server";

const BACKEND =
  process.env.PYTHON_BACKEND_URL ?? "http://localhost:8000";

export async function POST(req: NextRequest) {
  const body = await req.json();

  let upstream: Response;
  try {
    upstream = await fetch(`${BACKEND}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    // Backend is not running — return a helpful SSE error so the UI can
    // display it in the chat panel instead of a generic network failure.
    const msg = JSON.stringify({
      type: "error",
      message:
        "Python backend is not running. " +
        "Start it with: cd examples/chat-agent/python-backend && ./start.sh",
    });
    const done = JSON.stringify({ type: "done" });
    return new Response(`data: ${msg}\n\ndata: ${done}\n\n`, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
      },
    });
  }

  if (!upstream.ok) {
    const text = await upstream.text();
    const msg = JSON.stringify({
      type: "error",
      message: `Backend error ${upstream.status}: ${text}`,
    });
    const done = JSON.stringify({ type: "done" });
    return new Response(`data: ${msg}\n\ndata: ${done}\n\n`, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
      },
    });
  }

  // Pipe the upstream SSE stream directly to the browser.
  return new Response(upstream.body, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
