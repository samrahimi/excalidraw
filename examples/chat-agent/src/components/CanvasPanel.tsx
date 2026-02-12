"use client";

/**
 * CanvasPanel
 *
 * Houses two tabs:
 *  - "Diagram"  → the Excalidraw editor (dynamically imported, client-side only)
 *  - "Preview"  → an iframe pointing at the agent's running web server
 *
 * The preview tab accepts a `previewUrl` (a localhost URL where the agent's
 * generated site is served) rather than an HTML string.  This lets the agent
 * build a real server instead of a single-file blob.
 */

import dynamic from "next/dynamic";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ExcalidrawImperativeAPI = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ExcalidrawElement = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AppState = any;

const ExcalidrawCanvas = dynamic(() => import("./ExcalidrawCanvas"), {
  ssr: false,
  loading: () => (
    <div className="flex items-center justify-center w-full h-full bg-gray-50 text-gray-400">
      <div className="flex flex-col items-center gap-3">
        <svg
          className="w-8 h-8 animate-spin text-indigo-400"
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
        <span className="text-sm">Loading canvas…</span>
      </div>
    </div>
  ),
});

export type Tab = "diagram" | "preview";

interface Props {
  activeTab: Tab;
  onTabChange: (tab: Tab) => void;
  /** URL of the agent's running web server (e.g. http://localhost:3100). */
  previewUrl: string;
  onAPIReady: (api: ExcalidrawImperativeAPI) => void;
  onCanvasChange: (
    elements: readonly ExcalidrawElement[],
    appState: AppState,
  ) => void;
  onGenerateCode: () => void;
  isGeneratingCode: boolean;
}

export default function CanvasPanel({
  activeTab,
  onTabChange,
  previewUrl,
  onAPIReady,
  onCanvasChange,
  onGenerateCode,
  isGeneratingCode,
}: Props) {
  return (
    <div className="flex flex-col h-full bg-white">
      {/* Tab bar + Build button */}
      <div className="flex items-center justify-between border-b border-gray-200 px-4 py-2 bg-white flex-shrink-0">
        <div className="flex gap-1">
          <TabButton
            label="Diagram"
            active={activeTab === "diagram"}
            onClick={() => onTabChange("diagram")}
          />
          <TabButton
            label="Preview"
            active={activeTab === "preview"}
            onClick={() => onTabChange("preview")}
            badge={!!previewUrl}
          />
        </div>

        <button
          onClick={onGenerateCode}
          disabled={isGeneratingCode}
          className="flex items-center gap-2 px-3 py-1.5 text-sm font-medium rounded-lg
                     bg-indigo-600 hover:bg-indigo-700 text-white
                     disabled:bg-indigo-300 disabled:cursor-not-allowed
                     transition-colors"
          title="Ask the agent to build a website from the current canvas"
        >
          {isGeneratingCode ? (
            <svg
              className="w-3.5 h-3.5 animate-spin"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path d="M12 2v4m0 12v4M4.93 4.93l2.83 2.83m8.48 8.48 2.83 2.83M2 12h4m12 0h4M4.93 19.07l2.83-2.83m8.48-8.48 2.83-2.83" />
            </svg>
          ) : (
            <svg
              className="w-3.5 h-3.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M6.75 7.5 3 12l3.75 4.5m10.5 0L21 12l-3.75-4.5M14.25 4.5l-4.5 15"
              />
            </svg>
          )}
          Build Site
        </button>
      </div>

      {/* Panel content */}
      <div className="flex-1 relative overflow-hidden">
        {/*
         * Diagram tab — always mounted so Excalidraw state is preserved
         * when switching to Preview and back.
         */}
        <div
          className={`absolute inset-0 ${
            activeTab === "diagram" ? "block" : "hidden"
          }`}
        >
          <ExcalidrawCanvas onAPIReady={onAPIReady} onChange={onCanvasChange} />
        </div>

        {/* Preview tab */}
        <div
          className={`absolute inset-0 ${
            activeTab === "preview" ? "flex" : "hidden"
          } flex-col`}
        >
          {previewUrl ? (
            <>
              {/* URL bar */}
              <div className="flex items-center gap-2 px-3 py-1.5 bg-gray-50 border-b border-gray-200 flex-shrink-0">
                <svg
                  className="w-3.5 h-3.5 text-gray-400 flex-shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                >
                  <circle cx="12" cy="12" r="10" />
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"
                  />
                </svg>
                <a
                  href={previewUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs text-indigo-600 hover:underline truncate font-mono"
                >
                  {previewUrl}
                </a>
                <button
                  onClick={() => {
                    // Force-reload the iframe by briefly clearing and re-setting the src
                    const iframe = document.getElementById(
                      "preview-iframe",
                    ) as HTMLIFrameElement | null;
                    if (iframe) {
                      const src = iframe.src;
                      iframe.src = "";
                      setTimeout(() => {
                        iframe.src = src;
                      }, 50);
                    }
                  }}
                  className="ml-auto flex-shrink-0 text-gray-400 hover:text-gray-600"
                  title="Reload preview"
                >
                  <svg
                    className="w-3.5 h-3.5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                    />
                  </svg>
                </button>
              </div>
              <iframe
                id="preview-iframe"
                src={previewUrl}
                className="flex-1 w-full border-0"
                title="Agent-generated preview"
              />
            </>
          ) : (
            <div className="flex flex-col items-center justify-center h-full text-gray-400 gap-3">
              <svg
                className="w-12 h-12 text-gray-300"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.5}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M17.25 6.75 22.5 12l-5.25 5.25m-10.5 0L1.5 12l5.25-5.25m7.5-3-4.5 16.5"
                />
              </svg>
              <p className="text-sm font-medium text-gray-500">No preview yet</p>
              <p className="text-xs text-gray-400 max-w-xs text-center">
                Click <strong>Build Site</strong> or ask the agent to implement
                the design. The live preview will appear here once the server
                starts.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

interface TabButtonProps {
  label: string;
  active: boolean;
  onClick: () => void;
  badge?: boolean;
}

function TabButton({ label, active, onClick, badge }: TabButtonProps) {
  return (
    <button
      onClick={onClick}
      className={`relative px-4 py-1.5 text-sm font-medium rounded-lg transition-colors ${
        active
          ? "bg-indigo-100 text-indigo-700"
          : "text-gray-500 hover:text-gray-700 hover:bg-gray-100"
      }`}
    >
      {label}
      {badge && !active && (
        <span className="absolute top-1 right-1 w-1.5 h-1.5 bg-indigo-500 rounded-full" />
      )}
    </button>
  );
}
