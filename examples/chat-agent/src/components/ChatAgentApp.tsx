"use client";

/**
 * ChatAgentApp
 *
 * Top-level client component that:
 *  1. Owns all shared state: messages, canvas elements, HTML preview, active tab.
 *  2. Sends chat requests to /api/chat and processes the SSE stream.
 *  3. Converts Mermaid syntax → Excalidraw elements (client-side, with retry).
 *  4. Exports the canvas as a PNG screenshot when generating code.
 *  5. Renders the two-column layout (CanvasPanel + ChatPanel).
 *
 * Excalidraw types are intentionally kept as `any` to stay compatible with
 * both the npm 0.17.x release and the workspace 0.18.x build.
 */

import { useCallback, useRef, useState } from "react";

import CanvasPanel, { type Tab } from "./CanvasPanel";
import ChatPanel from "./ChatPanel";

import type { ApiMessage, Message, StreamEvent } from "@/types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

/**
 * Parses a Server-Sent Events stream and yields decoded StreamEvent objects.
 * Handles partial reads by buffering incomplete lines across iterations.
 */
async function* parseSSE(response: Response): AsyncGenerator<StreamEvent> {
  if (!response.body) {
    throw new Error("No response body");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split("\n");
    buffer = lines.pop() ?? ""; // keep incomplete trailing line

    for (const line of lines) {
      if (!line.startsWith("data: ")) {
        continue;
      }
      const payload = line.slice(6).trim();
      if (!payload || payload === "[DONE]") {
        continue;
      }
      try {
        yield JSON.parse(payload) as StreamEvent;
      } catch {
        // Skip malformed SSE frames
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Mermaid → Excalidraw conversion
// ---------------------------------------------------------------------------

/**
 * Converts a Mermaid diagram string into Excalidraw elements using the
 * browser-only @excalidraw/mermaid-to-excalidraw package.  Dynamic imports
 * ensure these never run on the server.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function mermaidToExcalidrawElements(
  mermaid: string,
): Promise<{ elements: any[]; files: any }> {
  const [{ parseMermaidToExcalidraw }, { convertToExcalidrawElements }] =
    await Promise.all([
      import("@excalidraw/mermaid-to-excalidraw"),
      import("@excalidraw/excalidraw"),
    ]);

  // parseMermaidToExcalidraw returns "skeleton" elements that must be
  // converted to full Excalidraw elements before calling updateScene().
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { elements: skeletonElements, files } = await (
    parseMermaidToExcalidraw as any
  )(mermaid);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const elements = (convertToExcalidrawElements as any)(skeletonElements);
  return { elements, files };
}

// ---------------------------------------------------------------------------
// Canvas screenshot export
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function exportCanvasToBase64(api: any): Promise<string | null> {
  try {
    const { exportToBlob } = await import("@excalidraw/excalidraw");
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

export default function ChatAgentApp() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [activeTab, setActiveTab] = useState<Tab>("diagram");
  const [htmlPreview, setHtmlPreview] = useState("");
  const [isGeneratingCode, setIsGeneratingCode] = useState(false);

  // Kept in a ref so that the API route always receives the current elements
  // without triggering re-renders on every canvas change.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const canvasElementsRef = useRef<readonly any[]>([]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const excalidrawAPI = useRef<any>(null);

  // Set when Mermaid conversion fails mid-stream; consumed after streaming ends.
  const pendingRetryRef = useRef<{ mermaid: string; error: string } | null>(
    null,
  );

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
  // Mermaid rendering (with one automatic retry on parse failure)
  // ---------------------------------------------------------------------------

  const renderDiagram = useCallback(
    async (mermaid: string, isRetry = false): Promise<void> => {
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
          content: `⚠ Diagram rendering failed: ${errMsg}`,
        });
        // Schedule a retry after the current stream ends (max one retry)
        if (!isRetry) {
          pendingRetryRef.current = { mermaid, error: errMsg };
        }
      }
    },
    [addMessage],
  );

  // ---------------------------------------------------------------------------
  // Core: send a chat message and handle the SSE response
  // ---------------------------------------------------------------------------

  const sendMessage = useCallback(
    async (
      userText: string,
      /** Optional PNG data-URL for visual context when generating code */
      screenshotDataUrl?: string | null,
    ) => {
      if (isStreaming) {
        return;
      }
      setIsStreaming(true);
      pendingRetryRef.current = null;

      // Build the user message payload (may include an inline screenshot image)
      const userContent: ApiMessage["content"] = screenshotDataUrl
        ? [
            { type: "text", text: userText },
            { type: "image_url", image_url: { url: screenshotDataUrl } },
          ]
        : userText;

      addMessage({ role: "user", content: userText });

      // Placeholder that we'll fill in as streaming progresses
      const assistantId = addMessage({
        role: "assistant",
        content: "",
        isStreaming: true,
      });

      // Build history (text only; current message may carry an image)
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
            canvasElements: canvasElementsRef.current,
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
              updateMessage(assistantId, {
                content: assistantContent,
                isStreaming: true,
              });
              break;

            case "diagram":
              updateMessage(assistantId, {
                toolProgress: {
                  type: "generating_diagram",
                  description: event.description,
                },
              });
              await renderDiagram(event.mermaid);
              updateMessage(assistantId, { toolProgress: undefined });
              break;

            case "code":
              updateMessage(assistantId, {
                toolProgress: {
                  type: "generating_code",
                  description: event.description,
                },
              });
              setHtmlPreview(event.html);
              setActiveTab("preview");
              setIsGeneratingCode(false);
              updateMessage(assistantId, { toolProgress: undefined });
              break;

            case "warning":
              addMessage({ role: "system", content: event.message });
              break;

            case "error":
              addMessage({
                role: "system",
                content: `Error: ${event.message}`,
              });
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
        updateMessage(assistantId, { content: errMsg, isStreaming: false });
        addMessage({ role: "system", content: `Request failed: ${errMsg}` });
      } finally {
        setIsStreaming(false);
        setIsGeneratingCode(false);

        // Auto-retry if a Mermaid conversion failed during this turn
        const retry = pendingRetryRef.current;
        if (retry) {
          pendingRetryRef.current = null;
          addMessage({
            role: "system",
            content: "Retrying diagram generation after conversion error…",
          });
          setTimeout(() => {
            sendMessage(
              `The Mermaid diagram failed to render. Error: "${retry.error}".\n` +
                `Failing syntax:\n\`\`\`\n${retry.mermaid}\n\`\`\`\n` +
                `Please fix the Mermaid syntax and generate the diagram again.`,
            );
          }, 100);
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isStreaming, messages, addMessage, updateMessage, renderDiagram],
  );

  // ---------------------------------------------------------------------------
  // "Generate Code" button handler
  // ---------------------------------------------------------------------------

  const handleGenerateCode = useCallback(async () => {
    if (isStreaming || isGeneratingCode) {
      return;
    }

    const api = excalidrawAPI.current;
    if (!api || canvasElementsRef.current.length === 0) {
      addMessage({
        role: "system",
        content:
          "The canvas is empty. Draw a diagram first, then generate code.",
      });
      return;
    }

    setIsGeneratingCode(true);

    // Export canvas as PNG so Claude can see the visual layout
    const screenshot = await exportCanvasToBase64(api);

    await sendMessage(
      "Please generate a complete, self-contained web application that implements the design shown in this canvas. Use modern HTML, CSS, and JavaScript. Import all libraries from CDN.",
      screenshot,
    );
  }, [isStreaming, isGeneratingCode, addMessage, sendMessage]);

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
    },
    [],
  );

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div className="flex h-screen w-screen overflow-hidden">
      {/* Left: Canvas (fills remaining width) */}
      <div className="flex-1 min-w-0 border-r border-gray-200">
        <CanvasPanel
          activeTab={activeTab}
          onTabChange={setActiveTab}
          htmlPreview={htmlPreview}
          onAPIReady={handleAPIReady}
          onCanvasChange={handleCanvasChange}
          onGenerateCode={handleGenerateCode}
          isGeneratingCode={isGeneratingCode || isStreaming}
        />
      </div>

      {/* Right: Chat sidebar (fixed width) */}
      <div className="w-96 flex-shrink-0 flex flex-col">
        <ChatPanel
          messages={messages}
          isStreaming={isStreaming}
          onSendMessage={sendMessage}
        />
      </div>
    </div>
  );
}
