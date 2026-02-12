import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Both packages ship as ESM and need transpilation for Next.js.
  transpilePackages: [
    "@excalidraw/excalidraw",
    "@excalidraw/mermaid-to-excalidraw",
  ],

  typescript: {
    // Excalidraw's .d.ts types vary between versions; don't block builds.
    ignoreBuildErrors: true,
  },

  // Silence the "multiple lockfiles" warning — this app intentionally lives
  // inside the Excalidraw monorepo but manages its own npm packages.
  outputFileTracingRoot: __dirname,
};

export default nextConfig;
