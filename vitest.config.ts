import { defineConfig } from "vitest/config";
import path from "node:path";

// This project had no test runner before this fix. Scoped deliberately narrow:
// only the pure-logic units covered here - not the chat route, the Next.js
// pages, or anything that needs a running server.
export default defineConfig({
  test: {
    environment: "node",
    include: ["lib/**/*.test.ts", "mcp-server/**/*.test.ts"],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
});
