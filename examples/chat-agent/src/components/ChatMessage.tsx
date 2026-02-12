"use client";

import type { Message } from "@/types";

interface Props {
  message: Message;
}

/** Renders a single chat message bubble. */
export default function ChatMessage({ message }: Props) {
  const isUser = message.role === "user";
  const isSystem = message.role === "system";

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
      {/* Avatar */}
      {!isUser && (
        <div className="w-7 h-7 rounded-full bg-indigo-600 flex items-center justify-center text-white text-xs font-bold mr-2 flex-shrink-0 mt-1">
          AI
        </div>
      )}

      <div
        className={`max-w-[80%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
          isUser
            ? "bg-indigo-600 text-white rounded-br-sm"
            : "bg-white border border-gray-200 text-gray-800 rounded-bl-sm shadow-sm"
        }`}
      >
        {/* Tool progress indicator */}
        {message.toolProgress && (
          <div className="mb-2">
            {message.toolProgress.type === "generating_diagram" && (
              <div className="flex items-center gap-2 text-indigo-400 text-xs">
                <SpinnerIcon />
                <span>Generating diagram…</span>
              </div>
            )}
            {message.toolProgress.type === "generating_code" && (
              <div className="flex items-center gap-2 text-indigo-400 text-xs">
                <SpinnerIcon />
                <span>Generating code…</span>
              </div>
            )}
            {message.toolProgress.type === "mermaid_error" && (
              <div className="text-amber-600 text-xs bg-amber-50 rounded p-2 mb-1">
                ⚠ {message.toolProgress.error}
              </div>
            )}
          </div>
        )}

        {/* Message text (with streaming cursor when active) */}
        <span
          className={
            message.isStreaming && message.content ? "streaming-cursor" : ""
          }
        >
          {message.content || (message.isStreaming ? "" : "…")}
        </span>

        {/* Blinking cursor when streaming hasn't produced content yet */}
        {message.isStreaming && !message.content && (
          <span className="streaming-cursor" />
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

function SpinnerIcon() {
  return (
    <svg
      className="w-3 h-3 animate-spin"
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
