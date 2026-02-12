// ---------------------------------------------------------------------------
// Shared types for the Excalidraw Chat Agent application
// ---------------------------------------------------------------------------

// ── Chat messages (UI) ────────────────────────────────────────────────────────

/**
 * A single content block within an assistant message.
 * Blocks are stored in the order they were received from the model so that
 * text, thinking, and tool calls render interleaved in the correct sequence.
 */
export type MessageBlock =
  | { type: "text"; content: string }
  | { type: "thinking"; content: string }
  | {
      type: "tool_use";
      id: string;
      name: string;
      input: Record<string, unknown>;
      /** Raw JSON fragments accumulating while the input is still streaming. */
      inputFragment?: string;
      /** Tool execution result (populated when tool_result arrives). */
      result?: string;
      isError?: boolean;
    };

/** A single message shown in the chat panel. */
export interface Message {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  /** True while this message is still being streamed from the agent. */
  isStreaming?: boolean;
  /**
   * Ordered content blocks for assistant messages — text, thinking, and tool
   * calls interleaved in the order they were received from the model.
   */
  blocks?: MessageBlock[];
}

// ── API request / response types ──────────────────────────────────────────────

/** Content part for multi-modal messages (text + image). */
export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

/** Shape of a message sent to /api/chat. */
export interface ApiMessage {
  role: "user" | "assistant" | "system";
  content: string | ContentPart[];
}

/** Body of POST /api/chat. */
export interface ChatRequest {
  /** Full conversation history. */
  messages: ApiMessage[];
  /** Current Excalidraw canvas elements. */
  canvas_elements: unknown[];
  /** Session ID (generated once per browser session). */
  session_id: string;
}

// ── Server-Sent Events emitted by /api/chat ───────────────────────────────────

export type StreamEvent =
  /** Incremental text content from the agent. */
  | { type: "text"; content: string }
  /** Incremental extended-thinking content. */
  | { type: "thinking"; content: string }
  /** A tool call has started (input not yet complete). */
  | { type: "tool_start"; id: string; name: string }
  /** A raw JSON fragment of a tool call's input being streamed. */
  | { type: "input_fragment"; id: string; fragment: string }
  /** Tool call complete with fully-parsed input. */
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  /** Tool execution result. */
  | { type: "tool_result"; tool_use_id: string; result: string; is_error: boolean }
  /** Stream finished successfully. */
  | { type: "done" }
  /** Unrecoverable error. */
  | { type: "error"; message: string };

// ── WebSocket messages (canvas bridge) ───────────────────────────────────────

/**
 * A high-level shape specification sent from the agent.
 * The frontend converts this into a proper Excalidraw element.
 */
export interface ShapeSpec {
  /** Stable ID assigned by the agent — used with modify_shape / remove_shape. */
  shape_id: string;
  type: "rectangle" | "ellipse" | "diamond" | "text" | "arrow" | "line";
  x: number;
  y: number;
  width?: number;
  height?: number;
  /** Text label inside shape (for non-text types). */
  label?: string;
  /** Text content for type="text" elements. */
  text?: string;
  stroke_color?: string;
  background_color?: string;
  font_size?: number;
}

/** Property changes allowed in a modify_shape command. */
export interface ShapeChanges {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  stroke_color?: string;
  background_color?: string;
  text?: string;
  font_size?: number;
}

/** Messages sent from the Python backend to the frontend over the canvas WebSocket. */
export type CanvasWsServerMessage =
  | { type: "create_diagram"; mermaid: string; description: string }
  | {
      type: "insert_diagram";
      mermaid: string;
      description: string;
      /** Absolute X for the top-left of the new diagram. null = auto-calculate. */
      x_offset: number | null;
      /** Absolute Y for the top of the new diagram. null = auto-calculate. */
      y_offset: number | null;
    }
  | { type: "add_shape"; spec: ShapeSpec }
  | { type: "remove_shape"; shape_id: string }
  | { type: "modify_shape"; shape_id: string; changes: ShapeChanges }
  | { type: "clear_canvas" }
  | { type: "preview_url"; url: string; description: string }
  | { type: "pong" };

/** Messages sent from the frontend to the Python backend over the canvas WebSocket. */
export type CanvasWsClientMessage =
  | { type: "canvas_state"; elements: unknown[]; session_id: string }
  | { type: "ping" };
