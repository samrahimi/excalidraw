"use client";

/**
 * ExcalidrawCanvas
 *
 * Thin wrapper around the Excalidraw component.  Because Excalidraw relies on
 * browser-only APIs (canvas, ResizeObserver, etc.) this component is loaded
 * dynamically with { ssr: false } by CanvasPanel – it never runs on the server.
 *
 * We use `any` for Excalidraw types here so this file compiles against both
 * the npm 0.17.x release and the workspace 0.18.x build.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
import { useRef } from "react";
import { Excalidraw } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";

interface Props {
  onAPIReady: (api: any) => void;
  onChange: (elements: readonly any[], appState: any) => void;
}

export default function ExcalidrawCanvas({ onAPIReady, onChange }: Props) {
  // Stable refs prevent stale-closure bugs without causing re-renders
  const onAPIReadyRef = useRef(onAPIReady);
  onAPIReadyRef.current = onAPIReady;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  return (
    <div className="excalidraw-wrapper w-full h-full">
      <Excalidraw
        excalidrawAPI={(api: any) => onAPIReadyRef.current(api)}
        onChange={(elements: any, appState: any) =>
          onChangeRef.current(elements, appState)
        }
        initialData={{
          appState: { viewBackgroundColor: "#ffffff" },
          scrollToContent: true,
        }}
        UIOptions={{
          canvasActions: {
            changeViewBackgroundColor: true,
            clearCanvas: true,
            export: { saveFileToDisk: true },
            loadScene: true,
            saveToActiveFile: true,
            toggleTheme: true,
            saveAsImage: true,
          },
        }}
      />
    </div>
  );
}
