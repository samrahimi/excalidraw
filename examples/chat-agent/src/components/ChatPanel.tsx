"use client";

import { useEffect, useRef, useState } from "react";

import ChatMessage from "./ChatMessage";

import type { Message } from "@/types";
import type { WsStatus } from "./ChatAgentApp";

interface Props {
  messages: Message[];
  isStreaming: boolean;
  wsStatus: WsStatus;
  onSendMessage: (text: string) => void;
}

const STARTER_PROMPTS = [
  "Draw a user authentication flow",
  "Create a microservices architecture diagram",
  "Sketch a landing page wireframe for a SaaS app",
  "Design a database schema for a blog",
];

export default function ChatPanel({
  messages,
  isStreaming,
  wsStatus,
  onSendMessage,
}: Props) {
  const [inputText, setInputText] = useState("");
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Auto-scroll to latest message
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = inputText.trim();
    if (!text || isStreaming) return;
    setInputText("");
    onSendMessage(text);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  return (
    <div className="flex flex-col h-full bg-gray-50">
      {/* Header */}
      <div className="px-4 py-3 border-b border-gray-200 bg-white flex-shrink-0">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-gray-800 text-sm">Agent Chat</h2>
          <WsStatusBadge status={wsStatus} />
        </div>
        <p className="text-xs text-gray-500 mt-0.5">
          Describe your idea — the agent will create diagrams and build your site
        </p>
      </div>

      {/* Message list */}
      <div className="flex-1 overflow-y-auto px-4 py-4 chat-messages">
        {messages.length === 0 ? (
          <EmptyState onPromptClick={onSendMessage} />
        ) : (
          <>
            {messages.map((msg) => (
              <ChatMessage key={msg.id} message={msg} />
            ))}
          </>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Input area */}
      <div className="px-4 py-3 border-t border-gray-200 bg-white flex-shrink-0">
        <form onSubmit={handleSubmit} className="flex items-end gap-2">
          <textarea
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Describe your idea or ask to refine the diagram…"
            rows={2}
            disabled={isStreaming}
            className="flex-1 resize-none rounded-xl border border-gray-300 px-3 py-2.5 text-sm
                       focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent
                       disabled:bg-gray-100 disabled:cursor-not-allowed
                       placeholder:text-gray-400 leading-snug"
          />
          <button
            type="submit"
            disabled={!inputText.trim() || isStreaming}
            className="h-10 w-10 rounded-xl bg-indigo-600 hover:bg-indigo-700
                       disabled:bg-indigo-300 disabled:cursor-not-allowed
                       flex items-center justify-center transition-colors flex-shrink-0"
            aria-label="Send message"
          >
            {isStreaming ? (
              <svg
                className="w-4 h-4 text-white animate-spin"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  d="M12 2v4m0 12v4M4.93 4.93l2.83 2.83m8.48 8.48 2.83 2.83M2 12h4m12 0h4M4.93 19.07l2.83-2.83m8.48-8.48 2.83-2.83"
                />
              </svg>
            ) : (
              <svg
                className="w-4 h-4 text-white"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M12 19V5M5 12l7-7 7 7"
                />
              </svg>
            )}
          </button>
        </form>
        <p className="text-xs text-gray-400 mt-1.5 text-center">
          Enter to send · Shift+Enter for new line
        </p>
      </div>
    </div>
  );
}

// ── WebSocket status indicator ────────────────────────────────────────────────

function WsStatusBadge({ status }: { status: WsStatus }) {
  const config = {
    connected: { color: "bg-emerald-400", label: "Connected" },
    connecting: { color: "bg-amber-400 animate-pulse", label: "Connecting…" },
    disconnected: { color: "bg-red-400", label: "Disconnected" },
  }[status];

  return (
    <div className="flex items-center gap-1.5" title={`Canvas bridge: ${config.label}`}>
      <span className={`w-2 h-2 rounded-full ${config.color}`} />
      <span className="text-xs text-gray-400">{config.label}</span>
    </div>
  );
}

// ── Empty state ───────────────────────────────────────────────────────────────

function EmptyState({ onPromptClick }: { onPromptClick: (p: string) => void }) {
  return (
    <div className="flex flex-col items-center justify-center h-full text-center px-4 py-8">
      <div className="w-14 h-14 rounded-2xl bg-indigo-100 flex items-center justify-center mb-4">
        <svg
          className="w-7 h-7 text-indigo-600"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.5}
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M9.813 15.904 9 18.75l-.813-2.846a4.5 4.5 0 0 0-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 0 0 3.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 0 0 3.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 0 0-3.09 3.09Z"
          />
        </svg>
      </div>
      <h3 className="font-semibold text-gray-700 mb-1">Start with an idea</h3>
      <p className="text-sm text-gray-500 mb-6 max-w-xs">
        Describe what you want to build. The agent will create diagrams on the
        canvas, then implement a working website — all through conversation.
      </p>
      <div className="flex flex-col gap-2 w-full max-w-xs">
        {STARTER_PROMPTS.map((prompt) => (
          <button
            key={prompt}
            onClick={() => onPromptClick(prompt)}
            className="text-left text-sm bg-white border border-gray-200 rounded-xl
                       px-4 py-2.5 text-gray-700 hover:border-indigo-400 hover:text-indigo-700
                       hover:bg-indigo-50 transition-colors"
          >
            {prompt}
          </button>
        ))}
      </div>
    </div>
  );
}
