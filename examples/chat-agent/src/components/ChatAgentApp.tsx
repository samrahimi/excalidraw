"use client";

/**
 * ChatAgentApp
 *
 * Top-level client component that:
 *  1. Owns all shared state: messages, canvas elements, preview URL, active tab.
 *  2. Maintains a persistent WebSocket to the Python backend for canvas tool
 *     communication (bidirectional, auto-reconnects on disconnect).
 *  3. Sends chat requests to /api/chat and processes the SSE stream.
 *  4. Handles canvas commands pushed from the backend over the WebSocket
 *     (create_diagram, insert_diagram, add_shape, remove_shape, modify_shape,
 *      clear_canvas, preview_url).
 *  5. Renders the two-column layout (CanvasPanel + ChatPanel).
 */

import { useCallback, useEffect, useRef, useState } from "react";

import CanvasPanel, { type Tab } from "./CanvasPanel";
import ChatPanel from "./ChatPanel";

import type {
  ApiMessage,
  CanvasWsServerMessage,
  Message,
  MessageBlock,
  ShapeChanges,
  ShapeSpec,
  StreamEvent,
} from "@/types";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const PYTHON_WS_URL =
  (typeof window !== "undefined"
    ? process.env.NEXT_PUBLIC_PYTHON_WS_URL
    : undefined) ?? "ws://localhost:8000";

const WS_RECONNECT_DELAY_MS = 2000;
const WS_PING_INTERVAL_MS = 30_000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

/** Generate a stable session ID for this browser session. */
function makeSessionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${uid()}`;
}

/** Parse an SSE stream into StreamEvent objects. */
async function* parseSSE(response: Response): AsyncGenerator<StreamEvent> {
  if (!response.body) throw new Error("No response body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (!line.startsWith("data: ")) continue;
      const payload = line.slice(6).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        yield JSON.parse(payload) as StreamEvent;
      } catch {
        // Skip malformed frames
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Mermaid → Excalidraw conversion
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function mermaidToExcalidrawElements(
  mermaid: string,
): Promise<{ elements: any[]; files: any }> {
  const [{ parseMermaidToExcalidraw }, { convertToExcalidrawElements }] =
    await Promise.all([
      import("@excalidraw/mermaid-to-excalidraw"),
      import("@excalidraw/excalidraw"),
    ]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { elements: skeletonElements, files } = await (
    parseMermaidToExcalidraw as any
  )(mermaid);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const elements = (convertToExcalidrawElements as any)(skeletonElements);
  return { elements, files };
}

// ---------------------------------------------------------------------------
// Canvas screenshot export (for "Generate Code" button)
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function exportCanvasToBase64(api: any): Promise<string | null> {
  try {
    const { exportToBlob } = await import("@excalidraw/excalidraw");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const blob = await (exportToBlob as any)({
      elements: api.getSceneElements(),
      appState: {
        ...api.getAppState(),
        exportWithDarkMode: false,
        exportBackground: true,
      },
      files: api.getFiles(),
      mimeType: "image/png",
      quality: 0.85,
    });
    return new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => resolve(null as unknown as string);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export type WsStatus = "connecting" | "connected" | "disconnected";

export default function ChatAgentApp() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [activeTab, setActiveTab] = useState<Tab>("diagram");
  const [previewUrl, setPreviewUrl] = useState("");
  const [wsStatus, setWsStatus] = useState<WsStatus>("connecting");

  // Kept in refs so callbacks don't stale-close over them
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const canvasElementsRef = useRef<readonly any[]>([]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const excalidrawAPI = useRef<any>(null);

  // Stable session ID for the lifetime of this page load
  const sessionIdRef = useRef<string>(makeSessionId());

  // WebSocket refs
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ---------------------------------------------------------------------------
  // Message helpers
  // ---------------------------------------------------------------------------

  const addMessage = useCallback((msg: Omit<Message, "id">): string => {
    const id = uid();
    setMessages((prev) => [...prev, { ...msg, id }]);
    return id;
  }, []);

  const updateMessage = useCallback(
    (id: string, patch: Partial<Omit<Message, "id">>) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === id ? { ...m, ...patch } : m)),
      );
    },
    [],
  );

  // ---------------------------------------------------------------------------
  // Mermaid rendering (called both from SSE diagram events and WebSocket)
  // ---------------------------------------------------------------------------

  const renderDiagram = useCallback(
    async (mermaid: string): Promise<void> => {
      try {
        const { elements, files } = await mermaidToExcalidrawElements(mermaid);
        excalidrawAPI.current?.updateScene({ elements });
        if (files && Object.keys(files).length > 0) {
          excalidrawAPI.current?.addFiles(Object.values(files));
        }
        excalidrawAPI.current?.scrollToContent?.();
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        addMessage({
          role: "system",
          content: `Diagram rendering failed: ${errMsg}`,
        });
      }
    },
    [addMessage],
  );

  // ---------------------------------------------------------------------------
  // Insert diagram (append, not replace) with optional offset
  // ---------------------------------------------------------------------------

  const insertDiagram = useCallback(
    async (
      mermaid: string,
      xOffset: number | null,
      yOffset: number | null,
    ): Promise<void> => {
      try {
        const { elements: newEls, files } =
          await mermaidToExcalidrawElements(mermaid);

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const existing: any[] = Array.from(
          excalidrawAPI.current?.getSceneElements() ?? [],
        );

        // Auto-calculate position: place new diagram to the right of existing content
        let dx = xOffset;
        let dy = yOffset;
        if (dx === null) {
          if (existing.length > 0) {
            dx =
              Math.max(...existing.map((el) => (el.x ?? 0) + (el.width ?? 0))) +
              80;
          } else {
            dx = 0;
          }
        }
        if (dy === null) {
          dy = existing.length > 0 ? Math.min(...existing.map((el) => el.y ?? 0)) : 0;
        }

        // Translate so the top-left of the new diagram starts at (dx, dy)
        const minX =
          newEls.length > 0 ? Math.min(...newEls.map((el) => el.x ?? 0)) : 0;
        const minY =
          newEls.length > 0 ? Math.min(...newEls.map((el) => el.y ?? 0)) : 0;

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const translated = newEls.map((el: any) => ({
          ...el,
          x: el.x - minX + dx,
          y: el.y - minY + dy,
        }));

        excalidrawAPI.current?.updateScene({
          elements: [...existing, ...translated],
        });
        if (files && Object.keys(files).length > 0) {
          excalidrawAPI.current?.addFiles(Object.values(files));
        }
        excalidrawAPI.current?.scrollToContent?.();
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        addMessage({ role: "system", content: `Diagram insert failed: ${errMsg}` });
      }
    },
    [addMessage],
  );

  // ---------------------------------------------------------------------------
  // Add a single shape to the canvas
  // ---------------------------------------------------------------------------

  const addShape = useCallback(
    async (spec: ShapeSpec): Promise<void> => {
      try {
        const { convertToExcalidrawElements } = await import(
          "@excalidraw/excalidraw"
        );

        // Build the skeleton element
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const skeleton: Record<string, any> = {
          type: spec.type,
          x: spec.x,
          y: spec.y,
          width: spec.width ?? 160,
          height: spec.height ?? 80,
        };
        if (spec.stroke_color) skeleton.strokeColor = spec.stroke_color;
        if (spec.background_color)
          skeleton.backgroundColor = spec.background_color;
        if (spec.type === "text") {
          skeleton.text = spec.text ?? spec.label ?? "";
          if (spec.font_size) skeleton.fontSize = spec.font_size;
          // text elements auto-size — clear explicit dimensions
          delete skeleton.width;
          delete skeleton.height;
        } else if (spec.label) {
          skeleton.label = {
            text: spec.label,
            ...(spec.font_size ? { fontSize: spec.font_size } : {}),
          };
        }

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const [converted] = (convertToExcalidrawElements as any)([skeleton]);

        // Override the generated ID with the agent-assigned one so that
        // subsequent modify_shape / remove_shape calls work by that ID.
        const element = { ...converted, id: spec.shape_id };

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const existing: any[] = Array.from(
          excalidrawAPI.current?.getSceneElements() ?? [],
        );
        excalidrawAPI.current?.updateScene({
          elements: [...existing, element],
        });
        excalidrawAPI.current?.scrollToContent?.();
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        addMessage({ role: "system", content: `Add shape failed: ${errMsg}` });
      }
    },
    [addMessage],
  );

  // ---------------------------------------------------------------------------
  // WebSocket management
  // ---------------------------------------------------------------------------

  const connectWebSocket = useCallback(() => {
    const sessionId = sessionIdRef.current;
    const ws = new WebSocket(`${PYTHON_WS_URL}/ws/canvas/${sessionId}`);
    wsRef.current = ws;

    ws.onopen = () => {
      setWsStatus("connected");
      // Sync current canvas state immediately on connect
      if (canvasElementsRef.current.length > 0) {
        ws.send(
          JSON.stringify({
            type: "canvas_state",
            elements: Array.from(canvasElementsRef.current),
            session_id: sessionId,
          }),
        );
      }
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data) as CanvasWsServerMessage;
        switch (msg.type) {
          case "create_diagram":
            renderDiagram(msg.mermaid);
            break;
          case "insert_diagram":
            insertDiagram(msg.mermaid, msg.x_offset, msg.y_offset);
            break;
          case "add_shape":
            addShape(msg.spec);
            break;
          case "remove_shape": {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const existing: any[] = Array.from(
              excalidrawAPI.current?.getSceneElements() ?? [],
            );
            excalidrawAPI.current?.updateScene({
              elements: existing.filter((el) => el.id !== msg.shape_id),
            });
            break;
          }
          case "modify_shape": {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const existing: any[] = Array.from(
              excalidrawAPI.current?.getSceneElements() ?? [],
            );
            const { changes } = msg;
            excalidrawAPI.current?.updateScene({
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              elements: existing.map((el: any) => {
                if (el.id !== msg.shape_id) return el;
                return {
                  ...el,
                  ...(changes.x !== undefined ? { x: changes.x } : {}),
                  ...(changes.y !== undefined ? { y: changes.y } : {}),
                  ...(changes.width !== undefined ? { width: changes.width } : {}),
                  ...(changes.height !== undefined
                    ? { height: changes.height }
                    : {}),
                  ...(changes.stroke_color !== undefined
                    ? { strokeColor: changes.stroke_color }
                    : {}),
                  ...(changes.background_color !== undefined
                    ? { backgroundColor: changes.background_color }
                    : {}),
                  ...(changes.text !== undefined ? { text: changes.text } : {}),
                  ...(changes.font_size !== undefined
                    ? { fontSize: changes.font_size }
                    : {}),
                };
              }),
            });
            break;
          }
          case "clear_canvas":
            excalidrawAPI.current?.updateScene({ elements: [] });
            break;
          case "preview_url":
            setPreviewUrl(msg.url);
            setActiveTab("preview");
            break;
          case "pong":
            break;
        }
      } catch {
        // Ignore malformed WebSocket messages
      }
    };

    ws.onclose = () => {
      setWsStatus("disconnected");
      wsRef.current = null;
      // Schedule reconnect
      reconnectTimerRef.current = setTimeout(() => {
        setWsStatus("connecting");
        connectWebSocket();
      }, WS_RECONNECT_DELAY_MS);
    };

    ws.onerror = () => {
      // onclose will fire after onerror, triggering the reconnect
      ws.close();
    };
  }, [renderDiagram, insertDiagram, addShape]);

  // Connect WebSocket on mount; clean up on unmount
  useEffect(() => {
    connectWebSocket();
    return () => {
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      wsRef.current?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Ping to keep WebSocket alive
  useEffect(() => {
    const id = setInterval(() => {
      const ws = wsRef.current;
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "ping" }));
      }
    }, WS_PING_INTERVAL_MS);
    return () => clearInterval(id);
  }, []);

  // ---------------------------------------------------------------------------
  // Core: send a chat message and handle the SSE response stream
  // ---------------------------------------------------------------------------

  const sendMessage = useCallback(
    async (
      userText: string,
      /** Optional PNG data-URL for visual context */
      screenshotDataUrl?: string | null,
    ) => {
      if (isStreaming) return;
      setIsStreaming(true);

      const userContent: ApiMessage["content"] = screenshotDataUrl
        ? [
            { type: "text", text: userText },
            { type: "image_url", image_url: { url: screenshotDataUrl } },
          ]
        : userText;

      addMessage({ role: "user", content: userText });

      // Placeholder assistant message that we fill in as the stream progresses
      const assistantId = addMessage({
        role: "assistant",
        content: "",
        isStreaming: true,
        blocks: [],
      });

      // Build history for the API (text-only; current message may carry an image)
      const historyMessages: ApiMessage[] = messages
        .filter((m) => m.role !== "system")
        .map((m) => ({
          role: m.role as "user" | "assistant",
          content: m.content,
        }));
      historyMessages.push({ role: "user", content: userContent });

      try {
        const response = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            messages: historyMessages,
            canvas_elements: canvasElementsRef.current,
            session_id: sessionIdRef.current,
          }),
        });

        if (!response.ok) {
          const errText = await response.text();
          throw new Error(`API ${response.status}: ${errText}`);
        }

        let assistantContent = "";

        for await (const event of parseSSE(response)) {
          switch (event.type) {
            case "text":
              assistantContent += event.content;
              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id !== assistantId) return m;
                  const blocks = m.blocks ?? [];
                  const last = blocks[blocks.length - 1];
                  // Merge into the previous text block if it's the last one
                  if (last?.type === "text") {
                    return {
                      ...m,
                      content: assistantContent,
                      blocks: [
                        ...blocks.slice(0, -1),
                        { type: "text" as const, content: last.content + event.content },
                      ],
                    };
                  }
                  return {
                    ...m,
                    content: assistantContent,
                    blocks: [...blocks, { type: "text" as const, content: event.content }],
                  };
                }),
              );
              break;

            case "thinking":
              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id !== assistantId) return m;
                  const blocks = m.blocks ?? [];
                  const last = blocks[blocks.length - 1];
                  if (last?.type === "thinking") {
                    return {
                      ...m,
                      blocks: [
                        ...blocks.slice(0, -1),
                        { type: "thinking" as const, content: last.content + event.content },
                      ],
                    };
                  }
                  return {
                    ...m,
                    blocks: [...blocks, { type: "thinking" as const, content: event.content }],
                  };
                }),
              );
              break;

            case "tool_start":
              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id !== assistantId) return m;
                  return {
                    ...m,
                    blocks: [
                      ...(m.blocks ?? []),
                      { type: "tool_use" as const, id: event.id, name: event.name, input: {} },
                    ],
                  };
                }),
              );
              break;

            case "input_fragment":
              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id !== assistantId) return m;
                  return {
                    ...m,
                    blocks: (m.blocks ?? []).map((b) =>
                      b.type === "tool_use" && b.id === event.id
                        ? { ...b, inputFragment: (b.inputFragment ?? "") + event.fragment }
                        : b,
                    ),
                  };
                }),
              );
              break;

            case "tool_use":
              // Finalise with parsed input; patch existing entry or create one
              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id !== assistantId) return m;
                  const blocks = m.blocks ?? [];
                  const exists = blocks.some(
                    (b) => b.type === "tool_use" && b.id === event.id,
                  );
                  if (exists) {
                    return {
                      ...m,
                      blocks: blocks.map((b) =>
                        b.type === "tool_use" && b.id === event.id
                          ? { ...b, input: event.input, inputFragment: undefined }
                          : b,
                      ),
                    };
                  }
                  return {
                    ...m,
                    blocks: [
                      ...blocks,
                      { type: "tool_use" as const, id: event.id, name: event.name, input: event.input },
                    ],
                  };
                }),
              );
              break;

            case "tool_result":
              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id !== assistantId) return m;
                  return {
                    ...m,
                    blocks: (m.blocks ?? []).map((b) =>
                      b.type === "tool_use" && b.id === event.tool_use_id
                        ? { ...b, result: event.result, isError: event.is_error }
                        : b,
                    ),
                  };
                }),
              );
              break;

            case "error":
              addMessage({ role: "system", content: `Error: ${event.message}` });
              break;

            case "done":
              break;
          }
        }

        updateMessage(assistantId, {
          content: assistantContent,
          isStreaming: false,
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id !== assistantId) return m;
            const blocks = m.blocks ?? [];
            return {
              ...m,
              content: errMsg,
              isStreaming: false,
              blocks: blocks.length
                ? [...blocks, { type: "text" as const, content: `Error: ${errMsg}` }]
                : [{ type: "text" as const, content: errMsg }],
            };
          }),
        );
        addMessage({ role: "system", content: `Request failed: ${errMsg}` });
      } finally {
        setIsStreaming(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isStreaming, messages, addMessage, updateMessage],
  );

  // ---------------------------------------------------------------------------
  // "Generate Code" button handler
  // ---------------------------------------------------------------------------

  const handleGenerateCode = useCallback(async () => {
    if (isStreaming) return;

    const api = excalidrawAPI.current;
    if (!api || canvasElementsRef.current.length === 0) {
      addMessage({
        role: "system",
        content: "The canvas is empty. Draw a diagram first, then generate code.",
      });
      return;
    }

    const screenshot = await exportCanvasToBase64(api);
    await sendMessage(
      "Please generate a complete, functional web application that implements the design shown in this canvas. Start with the simplest possible implementation.",
      screenshot,
    );
  }, [isStreaming, addMessage, sendMessage]);

  // ---------------------------------------------------------------------------
  // Canvas callbacks
  // ---------------------------------------------------------------------------

  const handleAPIReady = useCallback(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (api: any) => {
      excalidrawAPI.current = api;
    },
    [],
  );

  const handleCanvasChange = useCallback(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (elements: readonly any[], _appState: any) => {
      canvasElementsRef.current = elements;
      // Keep backend in sync via WebSocket
      const ws = wsRef.current;
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: "canvas_state",
            elements: Array.from(elements),
            session_id: sessionIdRef.current,
          }),
        );
      }
    },
    [],
  );

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div className="flex h-screen w-screen overflow-hidden">
      {/* Left: Canvas */}
      <div className="flex-1 min-w-0 border-r border-gray-200">
        <CanvasPanel
          activeTab={activeTab}
          onTabChange={setActiveTab}
          previewUrl={previewUrl}
          onAPIReady={handleAPIReady}
          onCanvasChange={handleCanvasChange}
          onGenerateCode={handleGenerateCode}
          isGeneratingCode={isStreaming}
        />
      </div>

      {/* Right: Chat sidebar */}
      <div className="w-96 flex-shrink-0 flex flex-col">
        <ChatPanel
          messages={messages}
          isStreaming={isStreaming}
          wsStatus={wsStatus}
          onSendMessage={sendMessage}
        />
      </div>
    </div>
  );
}
