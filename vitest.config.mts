import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // Lets tests import with the "@/..." alias from tsconfig.json.
  resolve: { tsconfigPaths: true },
  test: {
    // Browser-like by default. Server code (API routes, rate limiting) opts
    // into the Node environment with a `@vitest-environment node` comment.
    environment: "jsdom",
    setupFiles: ["./vitest.setup.ts"],
    restoreMocks: true,
    unstubGlobals: true,
    unstubEnvs: true,
  },
});
