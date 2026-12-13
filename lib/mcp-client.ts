import "server-only";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type Anthropic from "@anthropic-ai/sdk";
import { createMetaAdsMcpServer } from "@/mcp-server/index";

export interface MetaAdsMcpSession {
  client: Client;
  /** Tool definitions in the shape the Anthropic Messages API expects. */
  tools: Anthropic.Tool[];
  callTool: (name: string, input: Record<string, unknown>) => Promise<string>;
  close: () => Promise<void>;
}

/**
 * Builds the local Meta Ads MCP server in-process (one per chat request) and
 * connects an MCP client to it over the SDK's in-memory transport, then
 * lists its tools. Nothing here spawns a child process or touches the
 * filesystem for the server's own code, so this works the same way under
 * Vercel's serverless runtime as it does locally - there's no separate file
 * for Next.js's build-time file tracing to miss. The Meta access token / ad
 * account id are passed as a plain JS object to createMetaAdsMcpServer only -
 * they are never sent to Claude or persisted anywhere.
 */
export async function startMetaAdsMcpSession(config: {
  accessToken: string;
  adAccountId: string;
  /** The connected Facebook Page's id, if one has been linked. Needed for create_ad_creative. */
  pageId?: string | null;
  /** The Page's linked Instagram Business Account id, if any - see lib/adAccountAccess.ts's resolvePageInstagramIdentity. */
  instagramActorId?: string | null;
}): Promise<MetaAdsMcpSession> {
  const server = createMetaAdsMcpServer({
    accessToken: config.accessToken,
    adAccountId: config.adAccountId,
    pageId: config.pageId,
    instagramActorId: config.instagramActorId,
  });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "ads-chat-web", version: "0.1.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  const { tools } = await client.listTools();
  const anthropicTools: Anthropic.Tool[] = tools.map((tool) => ({
    name: tool.name,
    description: tool.description ?? "",
    input_schema: (tool.inputSchema ?? { type: "object", properties: {} }) as Anthropic.Tool.InputSchema,
  }));

  const callTool = async (name: string, input: Record<string, unknown>): Promise<string> => {
    const result = await client.callTool({ name, arguments: input });
    const content = result.content as Array<{ type: string; text?: string }> | undefined;
    const text = content
      ?.filter((block) => block.type === "text")
      .map((block) => block.text ?? "")
      .join("\n");
    return text || JSON.stringify(result);
  };

  return {
    client,
    tools: anthropicTools,
    callTool,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

// Tool schemas (name/description/input_schema) are static - hardcoded in
// mcp-server/index.ts's server.registerTool calls - and don't depend on
// which account's credentials are used to list them. Caching them for the
// lifetime of this server process lets app/api/chat/route.ts pass Claude a
// real tool list on every request without building a fresh in-process MCP
// server per message; see getMetaAdsToolSchemas.
let cachedToolSchemasPromise: Promise<Anthropic.Tool[]> | null = null;

/**
 * Returns the Meta ads MCP server's tool schemas, in the shape the
 * Anthropic Messages API expects, without the caller having to keep a live
 * session open. The very first call (per server process) builds the
 * in-process server once to list its tools, then closes it; every call
 * after that is served from the in-memory cache. Actually calling a tool
 * still goes through startMetaAdsMcpSession, building a real session with
 * the caller's own account credentials, only when a tool is actually needed.
 */
export async function getMetaAdsToolSchemas(config: {
  accessToken: string;
  adAccountId: string;
}): Promise<Anthropic.Tool[]> {
  if (!cachedToolSchemasPromise) {
    cachedToolSchemasPromise = startMetaAdsMcpSession(config)
      .then(async (session) => {
        const { tools } = session;
        await session.close();
        return tools;
      })
      .catch((error) => {
        // Don't cache a failure - let the next request try again.
        cachedToolSchemasPromise = null;
        throw error;
      });
  }
  return cachedToolSchemasPromise;
}
