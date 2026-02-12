// ---------------------------------------------------------------------------
// Shared types used across the chat-agent application
// ---------------------------------------------------------------------------

/** A single chat message shown in the UI */
export interface Message {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  /** True while this message is still being streamed from the API */
  isStreaming?: boolean;
  /** Optional progress indicator when a tool call is in progress */
  toolProgress?: ToolProgress;
}

export type ToolProgress =
  | { type: "generating_diagram"; description: string }
  | { type: "generating_code"; description: string }
  | { type: "mermaid_error"; error: string };

// ---------------------------------------------------------------------------
// API request / response types
// ---------------------------------------------------------------------------

/** Content part for multi-modal messages (text + image) */
export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

/** Shape of a message sent to /api/chat */
export interface ApiMessage {
  role: "user" | "assistant" | "system";
  content: string | ContentPart[];
}

/** Body of POST /api/chat */
export interface ChatRequest {
  /** Full conversation history */
  messages: ApiMessage[];
  /** Serialised Excalidraw elements for canvas context */
  canvasElements: unknown[];
  /** How many diagram-generation retries have been attempted */
  retryCount?: number;
}

// ---------------------------------------------------------------------------
// Server-Sent Events emitted by /api/chat
// ---------------------------------------------------------------------------

export type StreamEvent =
  | { type: "text"; content: string }
  /** LLM called generate_diagram – client should convert & render */
  | {
      type: "diagram";
      mermaid: string;
      description: string;
      toolCallId: string;
    }
  /** LLM called generate_code – client should show in preview */
  | { type: "code"; html: string; description: string; toolCallId: string }
  /** Non-fatal warning to surface in the chat */
  | { type: "warning"; message: string }
  /** Stream finished successfully */
  | { type: "done" }
  /** Unrecoverable error */
  | { type: "error"; message: string };
