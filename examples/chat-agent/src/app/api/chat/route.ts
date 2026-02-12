import OpenAI from "openai";

import type { NextRequest } from "next/server";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import type { ChatRequest, StreamEvent } from "@/types";

// ---------------------------------------------------------------------------
// OpenRouter client (OpenAI-compatible API)
// ---------------------------------------------------------------------------

const openai = new OpenAI({
  apiKey: process.env.OPENROUTER_API_KEY,
  baseURL: "https://openrouter.ai/api/v1",
  defaultHeaders: {
    "HTTP-Referer": "https://github.com/excalidraw/excalidraw",
    "X-Title": "Excalidraw Chat Agent",
  },
});

const MODEL = "anthropic/claude-opus-4.6";

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

const TOOLS: OpenAI.Chat.ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "generate_diagram",
      description:
        "Create or update a diagram on the Excalidraw canvas. " +
        "Call this tool whenever the user wants to visualise a concept, " +
        "process, architecture, data structure, or any other visual artefact. " +
        "The diagram is rendered using Mermaid syntax.",
      parameters: {
        type: "object",
        properties: {
          mermaid_syntax: {
            type: "string",
            description:
              "Valid Mermaid diagram syntax. " +
              "Supported types: flowchart, sequenceDiagram, classDiagram, " +
              "stateDiagram-v2, erDiagram, gantt, pie. " +
              "Examples:\n" +
              "  flowchart TD\\n    A[Start] --> B{Decision}\\n    B -->|Yes| C[Do it]\n" +
              "  sequenceDiagram\\n    Alice->>Bob: Hello\n" +
              "  classDiagram\\n    class Animal {\\n      +name: string\\n    }",
          },
          description: {
            type: "string",
            description: "One-sentence description of what the diagram shows",
          },
        },
        required: ["mermaid_syntax", "description"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "generate_code",
      description:
        "Generate a complete, self-contained HTML application from the " +
        "current canvas design or wireframe. The output is a single HTML file " +
        "that imports all JS/CSS from CDN and runs in a browser without a " +
        "build step. Call this when the user wants to see working code or a " +
        "live preview of their design.",
      parameters: {
        type: "object",
        properties: {
          html: {
            type: "string",
            description:
              "A complete HTML document (<!DOCTYPE html> … </html>). " +
              "Must include all CSS and JS inline or via CDN links. " +
              "Must be fully functional without any server-side code.",
          },
          description: {
            type: "string",
            description:
              "One-sentence description of the generated application",
          },
        },
        required: ["html", "description"],
      },
    },
  },
];

// ---------------------------------------------------------------------------
// System prompt builder
// ---------------------------------------------------------------------------

function buildSystemPrompt(canvasElements: unknown[]): string {
  const elementCount = Array.isArray(canvasElements)
    ? canvasElements.length
    : 0;

  const canvasSection =
    elementCount === 0
      ? "The canvas is currently empty."
      : `The canvas currently has ${elementCount} element(s). ${
          elementCount <= 15
            ? `Here is the JSON representation of those elements for context:\n\`\`\`json\n${JSON.stringify(
                canvasElements,
                null,
                2,
              )}\n\`\`\``
            : "The canvas is populated with many elements."
        }`;

  return `You are an expert design assistant embedded in Excalidraw, a collaborative whiteboard tool.

Your job is to help users go from ideas → diagrams → working code.

## Tools available
- **generate_diagram**: Renders a Mermaid diagram on the Excalidraw canvas. Use this whenever the user asks you to draw, sketch, visualise, or diagram anything.
- **generate_code**: Generates a self-contained HTML app from the current canvas. Use this when asked to "build it", "generate code", "make it interactive", or similar.

## Guidelines
- Always use generate_diagram when creating or updating a diagram. Never just describe a diagram in text.
- When writing Mermaid, prefer **flowchart TD** for process/flow diagrams and **sequenceDiagram** for interactions.
- Keep diagrams concise (≤ 20 nodes) for readability.
- When generating HTML, use modern, responsive design. Import libraries (React, Vue, Tailwind, Chart.js, etc.) from CDN as needed. The output must work without any build step.
- After calling a tool, briefly explain what you did and offer next steps.

## Current canvas state
${canvasSection}`;
}

// ---------------------------------------------------------------------------
// Helper: merge streaming tool-call deltas into a flat array
// ---------------------------------------------------------------------------

interface BuiltToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

function mergeToolCallDelta(
  acc: Map<number, BuiltToolCall>,
  delta: OpenAI.Chat.ChatCompletionChunk.Choice.Delta.ToolCall,
) {
  if (!acc.has(delta.index)) {
    acc.set(delta.index, {
      id: "",
      type: "function",
      function: { name: "", arguments: "" },
    });
  }
  const tc = acc.get(delta.index)!;
  if (delta.id) {
    tc.id = delta.id;
  }
  if (delta.function?.name) {
    tc.function.name += delta.function.name;
  }
  if (delta.function?.arguments) {
    tc.function.arguments += delta.function.arguments;
  }
}

// ---------------------------------------------------------------------------
// Core streaming loop: handles multi-turn tool calling
// ---------------------------------------------------------------------------

async function runChatLoop(
  messages: ChatCompletionMessageParam[],
  send: (event: StreamEvent) => void,
) {
  const MAX_ITERATIONS = 6; // safety cap on tool-call rounds

  for (let iteration = 0; iteration < MAX_ITERATIONS; iteration++) {
    const stream = await openai.chat.completions.create({
      model: MODEL,
      messages,
      tools: TOOLS,
      tool_choice: "auto",
      stream: true,
      max_tokens: 8192,
    });

    let assistantText = "";
    const toolCallMap = new Map<number, BuiltToolCall>();
    let finishReason: string | null = null;

    for await (const chunk of stream) {
      const choice = chunk.choices[0];
      if (!choice) {
        continue;
      }

      finishReason = choice.finish_reason ?? finishReason;

      const delta = choice.delta;

      // Stream text content directly to the client
      if (delta.content) {
        assistantText += delta.content;
        send({ type: "text", content: delta.content });
      }

      // Accumulate tool-call argument fragments
      if (delta.tool_calls) {
        for (const tc of delta.tool_calls) {
          mergeToolCallDelta(toolCallMap, tc);
        }
      }
    }

    const toolCalls = Array.from(toolCallMap.values());

    // Record the assistant turn in history
    messages.push({
      role: "assistant",
      content: assistantText || null,
      // Only include tool_calls when they exist (some providers reject the key otherwise)
      ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
    } as ChatCompletionMessageParam);

    // If the model stopped for any reason other than wanting to call tools, we're done.
    if (finishReason !== "tool_calls" || toolCalls.length === 0) {
      break;
    }

    // Execute each tool call and feed results back to the model
    for (const tc of toolCalls) {
      let toolResult: string;

      try {
        const args = JSON.parse(tc.function.arguments);

        if (tc.function.name === "generate_diagram") {
          send({
            type: "diagram",
            mermaid: args.mermaid_syntax as string,
            description: (args.description as string) ?? "",
            toolCallId: tc.id,
          });
          toolResult = JSON.stringify({
            success: true,
            message: "Diagram rendered on the canvas successfully.",
          });
        } else if (tc.function.name === "generate_code") {
          send({
            type: "code",
            html: args.html as string,
            description: (args.description as string) ?? "",
            toolCallId: tc.id,
          });
          toolResult = JSON.stringify({
            success: true,
            message: "Code generated and displayed in the Preview tab.",
          });
        } else {
          toolResult = JSON.stringify({
            error: `Unknown tool: ${tc.function.name}`,
          });
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        send({ type: "warning", message: `Tool execution error: ${errMsg}` });
        toolResult = JSON.stringify({ error: errMsg });
      }

      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: toolResult,
      });
    }
    // Loop back to let the model continue after seeing tool results
  }
}

// ---------------------------------------------------------------------------
// Route handler
// ---------------------------------------------------------------------------

export async function POST(req: NextRequest) {
  const body = (await req.json()) as ChatRequest;
  const { messages: clientMessages, canvasElements = [] } = body;

  // Build the full message list to send to the model
  const apiMessages: ChatCompletionMessageParam[] = [
    { role: "system", content: buildSystemPrompt(canvasElements) },
    ...(clientMessages.map((m) => ({
      role: m.role,
      content: m.content,
    })) as ChatCompletionMessageParam[]),
  ];

  // Set up a TransformStream for Server-Sent Events
  const encoder = new TextEncoder();
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();

  const send = (event: StreamEvent) => {
    writer.write(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
  };

  // Run the tool-calling loop in the background so we can return the stream
  // response immediately.
  runChatLoop(apiMessages, send)
    .then(() => send({ type: "done" }))
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      send({ type: "error", message: msg });
    })
    .finally(() => writer.close());

  return new Response(readable, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no", // disable nginx buffering
    },
  });
}
