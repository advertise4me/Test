import { describe, expect, it } from "vitest";
import { startMetaAdsMcpSession } from "@/lib/mcp-client";

// Regression test for the Dec 2026 "silent 502" bug: the Meta ads MCP
// server is spawned as a child process with stderr: "pipe" (see
// mcp-server/index.ts and lib/mcp-client.ts), which makes the SDK capture
// the child's stderr into an in-memory stream instead of inheriting the
// parent's. Every console.error a tool handler or meta-client.ts makes
// (including Meta's own raw Graph API error logging) was being captured
// into that stream and never read, so it silently vanished instead of
// reaching the dev server's console - a confirm-action failure (502)
// printed nothing anywhere a developer would look. startMetaAdsMcpSession
// must forward that stream to this process's own stderr.
//
// Missing env vars make the spawned server log a known, fixed string to
// its own stderr and exit immediately (mcp-server/index.ts) - a
// deterministic, network-free way to produce real child-process stderr
// output without needing live Meta credentials.
describe("startMetaAdsMcpSession", () => {
  it("forwards the spawned MCP server's stderr to this process's own stderr", async () => {
    let captured = "";
    const originalWrite = process.stderr.write.bind(process.stderr);
    (process.stderr as typeof process.stderr).write = ((chunk: unknown, ...args: unknown[]) => {
      captured += String(chunk);
      return (originalWrite as (...a: unknown[]) => boolean)(chunk, ...args);
    }) as typeof process.stderr.write;

    try {
      await expect(startMetaAdsMcpSession({ accessToken: "", adAccountId: "" })).rejects.toThrow();
    } finally {
      process.stderr.write = originalWrite;
    }

    expect(captured).toContain("meta-ads-mcp: missing META_ACCESS_TOKEN or META_AD_ACCOUNT_ID");
  }, 15000);
});
