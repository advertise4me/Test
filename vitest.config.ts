import { defineConfig } from "vitest/config";
import path from "node:path";

// Scoped deliberately narrow (see AGENTS.md task notes): this project had no
// test runner before the Dec 2026 campaign-launch bug fix. Only the
// pure-logic units introduced/fixed for that bug are covered here - not the
// chat route, the Next.js pages, or anything that needs a running server.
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
