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
      // Outside Next's own server bundler there's no "react-server" build
      // condition to pick server-only's noop "empty.js" export, so plain
      // Node (vitest included) resolves its default export instead, which
      // throws unconditionally on import. lib/pendingActions.ts imports
      // "server-only" (it really only belongs on the server, same as the
      // other write-tool lib modules) but is otherwise pure in-memory logic
      // with no I/O, so it's worth unit testing - this alias is the test-only
      // equivalent of the condition Next.js applies at build time.
      "server-only": path.resolve(__dirname, "node_modules/server-only/empty.js"),
    },
  },
});
