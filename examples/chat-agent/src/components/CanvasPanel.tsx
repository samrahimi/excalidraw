"use client";

/**
 * CanvasPanel
 *
 * Houses two tabs:
 *  - "Diagram"  → the Excalidraw editor (dynamically imported, client-side only)
 *  - "Preview"  → an iframe that renders the LLM-generated HTML
 *
 * Excalidraw is loaded lazily (ssr: false) so it never runs on the server.
 */

import dynamic from "next/dynamic";

// Use loose types to stay compatible with both npm 0.17.x and workspace 0.18.x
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
  htmlPreview: string;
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
  htmlPreview,
  onAPIReady,
  onCanvasChange,
  onGenerateCode,
  isGeneratingCode,
}: Props) {
  return (
    <div className="flex flex-col h-full bg-white">
      {/* Tab bar + Generate Code button */}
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
            badge={!!htmlPreview}
          />
        </div>

        <button
          onClick={onGenerateCode}
          disabled={isGeneratingCode}
          className="flex items-center gap-2 px-3 py-1.5 text-sm font-medium rounded-lg
                     bg-indigo-600 hover:bg-indigo-700 text-white
                     disabled:bg-indigo-300 disabled:cursor-not-allowed
                     transition-colors"
          title="Generate a working HTML app from the current canvas"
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
          Generate Code
        </button>
      </div>

      {/* Panel content */}
      <div className="flex-1 relative overflow-hidden">
        {/*
         * Diagram tab — always mounted in the DOM so Excalidraw state is
         * preserved when the user switches to Preview and back.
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
          {htmlPreview ? (
            <iframe
              srcDoc={htmlPreview}
              className="flex-1 w-full border-0"
              sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups"
              title="Generated app preview"
            />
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
              <p className="text-sm font-medium text-gray-500">
                No preview yet
              </p>
              <p className="text-xs text-gray-400 max-w-xs text-center">
                Click <strong>Generate Code</strong> or ask the AI to generate a
                web app from your diagram.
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
