import ClientRoot from "@/components/ClientRoot";

/**
 * Root page – Server Component.
 *
 * Delegates all rendering to ClientRoot (a Client Component) which loads
 * the Excalidraw canvas and chat UI entirely in the browser.
 *
 * Excalidraw 0.17.6 automatically falls back to loading fonts from its
 * unpkg CDN when window.EXCALIDRAW_ASSET_PATH is not set, so no asset
 * copying or path configuration is needed.
 */
export default function Page() {
  return (
    <main className="h-screen w-screen overflow-hidden">
      <ClientRoot />
    </main>
  );
}
