import "./globals.css";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Excalidraw Chat Agent",
  description:
    "Conversational idea-to-diagram-to-code using Excalidraw and Claude",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
