"use client";

/**
 * ClientRoot
 *
 * Client Component boundary required by Next.js 15: `ssr: false` is only
 * allowed inside Client Components, not Server Components.
 *
 * This thin wrapper loads ChatAgentApp (and therefore Excalidraw) only in the
 * browser, keeping the server bundle free of canvas / DOM-only code.
 */

import dynamic from "next/dynamic";

const ChatAgentApp = dynamic(() => import("./ChatAgentApp"), { ssr: false });

export default function ClientRoot() {
  return <ChatAgentApp />;
}
