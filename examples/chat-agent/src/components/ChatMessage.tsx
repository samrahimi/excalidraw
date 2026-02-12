"use client";

import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Message, MessageBlock } from "@/types";

interface Props {
  message: Message;
}

/** Renders a single chat message bubble with interleaved thinking / tool-use blocks. */
export default function ChatMessage({ message }: Props) {
  const isUser = message.role === "user";
  const isSystem = message.role === "system";

  // ── System messages ──────────────────────────────────────────────────────
  if (isSystem) {
    return (
      <div className="flex justify-center my-2">
        <div className="bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded-lg px-3 py-2 max-w-[90%]">
          {message.content}
        </div>
      </div>
    );
  }

  return (
    <div className={`flex ${isUser ? "justify-end" : "justify-start"} mb-3`}>
      {/* AI avatar */}
      {!isUser && (
        <div className="w-7 h-7 rounded-full bg-indigo-600 flex items-center justify-center text-white text-xs font-bold mr-2 flex-shrink-0 mt-1">
          AI
        </div>
      )}

      <div
        className={`flex flex-col gap-1.5 ${isUser ? "items-end" : "items-start"} max-w-[82%]`}
      >
        {isUser ? (
          <div className="rounded-2xl px-4 py-3 text-sm leading-relaxed bg-indigo-600 text-white rounded-br-sm">
            {message.content}
          </div>
        ) : (
          <AssistantBlocks message={message} />
        )}
      </div>

      {/* User avatar */}
      {isUser && (
        <div className="w-7 h-7 rounded-full bg-gray-300 flex items-center justify-center text-gray-600 text-xs font-bold ml-2 flex-shrink-0 mt-1">
          You
        </div>
      )}
    </div>
  );
}

// ── Assistant blocks rendered in arrival order ────────────────────────────────

function AssistantBlocks({ message }: { message: Message }) {
  const blocks = message.blocks ?? [];
  const lastIdx = blocks.length - 1;

  // Nothing received yet while still streaming → pulsing cursor placeholder
  if (blocks.length === 0) {
    if (message.isStreaming) {
      return (
        <div className="rounded-2xl px-4 py-3 text-sm bg-white border border-gray-200 text-gray-800 rounded-bl-sm shadow-sm">
          <span className="streaming-cursor" />
        </div>
      );
    }
    // Fallback: show content directly (e.g. error set before any streaming)
    if (message.content) {
      return (
        <div className="rounded-2xl px-4 py-3 text-sm bg-white border border-gray-200 text-gray-800 rounded-bl-sm shadow-sm">
          {message.content}
        </div>
      );
    }
    return null;
  }

  return (
    <>
      {blocks.map((block, i) => {
        const isLast = i === lastIdx;
        const showCursor = !!message.isStreaming && isLast;

        if (block.type === "text") {
          return (
            <div
              key={i}
              className={`rounded-2xl px-4 py-3 text-sm leading-relaxed bg-white border border-gray-200 text-gray-800 rounded-bl-sm shadow-sm chat-markdown${showCursor ? " streaming-cursor-block" : ""}`}
            >
              {block.content ? (
                <ReactMarkdown remarkPlugins={[remarkGfm]}>
                  {block.content}
                </ReactMarkdown>
              ) : (
                <span className="streaming-cursor" />
              )}
            </div>
          );
        }

        if (block.type === "thinking") {
          return (
            <ThinkingBlock key={i} content={block.content} isStreaming={showCursor} />
          );
        }

        if (block.type === "tool_use") {
          return <ToolUseBlock key={block.id} block={block} />;
        }

        return null;
      })}
    </>
  );
}

// ── Thinking block (collapsible) ─────────────────────────────────────────────

function ThinkingBlock({
  content,
  isStreaming,
}: {
  content: string;
  isStreaming: boolean;
}) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="w-full">
      <button
        onClick={() => setExpanded((v) => !v)}
        className="flex items-center gap-1.5 text-xs text-gray-400 hover:text-gray-600 transition-colors py-0.5"
      >
        {isStreaming ? (
          <SpinnerIcon className="w-3 h-3 text-purple-400 animate-spin" />
        ) : (
          <ChevronIcon
            className={`w-3 h-3 transition-transform ${expanded ? "rotate-90" : ""}`}
          />
        )}
        <span className="italic text-purple-500">
          {isStreaming ? "Thinking…" : "Thought process"}
        </span>
      </button>

      {expanded && (
        <div className="mt-1 ml-4 pl-3 border-l-2 border-purple-100 text-xs text-gray-500 leading-relaxed max-h-40 overflow-y-auto whitespace-pre-wrap bg-purple-50 rounded-r-lg py-2 pr-2">
          {content}
        </div>
      )}
    </div>
  );
}

// ── Tool-use block ───────────────────────────────────────────────────────────

type ToolBlock = Extract<MessageBlock, { type: "tool_use" }>;

function ToolUseBlock({ block }: { block: ToolBlock }) {
  const isDone = block.result !== undefined;
  const isError = block.isError;
  const isInputStreaming = !!block.inputFragment;

  const inputSummary = isInputStreaming
    ? null
    : getInputSummary(block.name, block.input);

  return (
    <div
      className={`flex items-start gap-2 text-xs px-3 py-2 rounded-lg border w-full ${
        isError
          ? "bg-red-50 border-red-200 text-red-600"
          : isDone
            ? "bg-emerald-50 border-emerald-200 text-emerald-700"
            : "bg-sky-50 border-sky-200 text-sky-600"
      }`}
    >
      <span className="flex-shrink-0 mt-0.5">
        {!isDone ? (
          <SpinnerIcon className="w-3 h-3 animate-spin" />
        ) : isError ? (
          <span className="text-red-500">✗</span>
        ) : (
          <span className="text-emerald-500">✓</span>
        )}
      </span>

      <div className="flex-1 min-w-0">
        <span className="font-mono font-semibold">{block.name}</span>
        {inputSummary && (
          <span className="ml-2 text-gray-500 truncate block">{inputSummary}</span>
        )}
        {isInputStreaming && (
          <pre className="mt-1 text-[10px] font-mono text-sky-700 bg-sky-100 rounded p-1.5 overflow-x-auto max-h-24 overflow-y-auto whitespace-pre-wrap break-all streaming-cursor">
            {block.inputFragment}
          </pre>
        )}
        {isDone && block.result && !isError && (
          <span className="block text-gray-500 truncate mt-0.5">
            → {block.result.slice(0, 80)}
          </span>
        )}
        {isDone && isError && block.result && (
          <span className="block text-red-500 truncate mt-0.5">
            {block.result.slice(0, 80)}
          </span>
        )}
      </div>
    </div>
  );
}

function getInputSummary(
  name: string,
  input: Record<string, unknown>,
): string | null {
  switch (name) {
    case "create_diagram":
      return (input.description as string) ?? null;
    case "insert_diagram":
      return (input.description as string) ?? null;
    case "view_canvas":
      return null;
    case "clear_canvas":
      return null;
    case "register_preview":
      return (input.url as string) ?? null;
    case "Bash":
      return truncate((input.command as string) ?? "", 60);
    case "Write":
      return truncate((input.file_path as string) ?? "", 60);
    case "Read":
      return truncate((input.file_path as string) ?? "", 60);
    case "Edit":
      return truncate((input.file_path as string) ?? "", 60);
    case "Glob":
      return truncate((input.pattern as string) ?? "", 60);
    case "Grep":
      return truncate((input.pattern as string) ?? "", 60);
    default:
      return null;
  }
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + "…" : s;
}

// ── Icon helpers ─────────────────────────────────────────────────────────────

function SpinnerIcon({ className = "w-3 h-3" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M12 2v4m0 12v4M4.93 4.93l2.83 2.83m8.48 8.48 2.83 2.83M2 12h4m12 0h4M4.93 19.07l2.83-2.83m8.48-8.48 2.83-2.83"
      />
    </svg>
  );
}

function ChevronIcon({ className = "w-3 h-3" }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="M9 18l6-6-6-6" />
    </svg>
  );
}
