import "server-only";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type Anthropic from "@anthropic-ai/sdk";

const PROJECT_ROOT = process.cwd();
const TSX_CLI = path.join(PROJECT_ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const MCP_SERVER_ENTRY = path.join(PROJECT_ROOT, "mcp-server", "index.ts");

export interface MetaAdsMcpSession {
  client: Client;
  /** Tool definitions in the shape the Anthropic Messages API expects. */
  tools: Anthropic.Tool[];
  callTool: (name: string, input: Record<string, unknown>) => Promise<string>;
  close: () => Promise<void>;
}

/**
 * Spawns the local Meta Ads MCP server as a short-lived child process (one per
 * chat request), connects an MCP client to it over stdio, and lists its tools.
 * The Meta access token / ad account id are passed as env vars to the child
 * process only - they are never sent to Claude or persisted anywhere.
 */
export async function startMetaAdsMcpSession(config: {
  accessToken: string;
  adAccountId: string;
  /** The connected Facebook Page's id, if one has been linked. Needed for create_ad_creative. */
  pageId?: string | null;
  /** The Page's linked Instagram Business Account id, if any - see lib/adAccountAccess.ts's resolvePageInstagramIdentity. */
  instagramActorId?: string | null;
}): Promise<MetaAdsMcpSession> {
  const transport = new StdioClientTransport({
    command: process.execPath, // the current Node.js binary
    args: [TSX_CLI, MCP_SERVER_ENTRY],
    env: {
      ...processEnvWhitelist(),
      META_ACCESS_TOKEN: config.accessToken,
      META_AD_ACCOUNT_ID: config.adAccountId,
      ...(config.pageId ? { META_PAGE_ID: config.pageId } : {}),
      ...(config.instagramActorId ? { META_INSTAGRAM_ACTOR_ID: config.instagramActorId } : {}),
    },
    stderr: "pipe",
  });

  // With stderr: "pipe", the SDK captures the child's stderr into an
  // in-memory stream (transport.stderr) instead of inheriting the parent's -
  // if nothing reads it, every console.error/log call made inside
  // mcp-server/ (including Meta's own raw Graph API error logging) is
  // silently discarded before it ever reaches this server's own console.
  // Forward it through so a failure in the subprocess is never invisible.
  transport.stderr?.on("data", (chunk: Buffer) => {
    process.stderr.write(`[meta-ads-mcp] ${chunk}`);
  });

  const client = new Client({ name: "ads-chat-web", version: "0.1.0" });
  await client.connect(transport);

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
    },
  };
}

// Tool schemas (name/description/input_schema) are static - hardcoded in
// mcp-server/index.ts's server.registerTool calls - and don't depend on
// which account's credentials are used to list them. Caching them for the
// lifetime of this server process lets app/api/chat/route.ts pass Claude a
// real tool list on every request without spawning the child process per
// message; see getMetaAdsToolSchemas.
let cachedToolSchemasPromise: Promise<Anthropic.Tool[]> | null = null;

/**
 * Returns the Meta ads MCP server's tool schemas, in the shape the
 * Anthropic Messages API expects, without the caller having to keep a live
 * session open. The very first call (per server process) spawns the child
 * process once to list its tools, then closes it; every call after that is
 * served from the in-memory cache - no further spawning. Actually calling a
 * tool still goes through startMetaAdsMcpSession, spawning a real session
 * with the caller's own account credentials, only when a tool is actually
 * needed.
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
        // Don't cache a failure - let the next request try spawning again.
        cachedToolSchemasPromise = null;
        throw error;
      });
  }
  return cachedToolSchemasPromise;
}

/** A minimal, safe environment for the spawned MCP server child process. */
function processEnvWhitelist(): Record<string, string> {
  const allowed = ["PATH", "HOME", "NODE_ENV", "META_GRAPH_API_VERSION"];
  const env: Record<string, string> = {};
  for (const key of allowed) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}
