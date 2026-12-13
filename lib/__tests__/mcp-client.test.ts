import { describe, expect, it } from "vitest";
import { startMetaAdsMcpSession } from "@/lib/mcp-client";

// Regression test for the "Could not load the Meta ads tool list: MCP error
// -32000: Connection closed" bug seen only on Vercel: startMetaAdsMcpSession
// used to spawn the Meta ads MCP server as a child process (`tsx
// mcp-server/index.ts`) and connect to it over stdio. A runtime-constructed
// child_process path isn't visible to Next.js's build-time file tracing, so
// the spawned file wasn't included in the deployed serverless function
// bundle - the child process failed to start and the stdio pipe closed
// immediately. It now builds the MCP server (mcp-server/index.ts's
// createMetaAdsMcpServer) in-process and connects to it over the MCP SDK's
// in-memory transport instead, so there's no separate file to miss and
// nothing to spawn. This also means a tool handler's console.error can never
// be silently swallowed the way the old stdio pipe could drop it if nothing
// drained it - there's no pipe at all; it's the same process's own stderr.
describe("startMetaAdsMcpSession", () => {
  it("builds and connects to the Meta ads MCP server without spawning a child process", async () => {
    const session = await startMetaAdsMcpSession({ accessToken: "test-token", adAccountId: "act_123" });
    try {
      expect(session.tools.length).toBeGreaterThan(0);
      expect(session.tools.map((tool) => tool.name)).toContain("list_campaigns");
    } finally {
      await session.close();
    }
  });

  it("rejects when the access token or ad account id is missing", async () => {
    await expect(startMetaAdsMcpSession({ accessToken: "", adAccountId: "" })).rejects.toThrow(
      "accessToken and adAccountId are required",
    );
  });
});
