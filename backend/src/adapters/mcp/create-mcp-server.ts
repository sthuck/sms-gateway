import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

export const MCP_SERVER_NAME = "sms-gateway";
export const MCP_SERVER_VERSION = "0.1.0";

/**
 * Fresh MCP server instance (stateless: one per HTTP request).
 * Placeholder tool only — real stream tools land in STH-34.
 */
export function createMcpServer(): McpServer {
  const server = new McpServer({
    name: MCP_SERVER_NAME,
    version: MCP_SERVER_VERSION,
  });

  server.registerTool(
    "ping",
    {
      description:
        "Placeholder health tool. Real stream tools (list_streams, get_stream_messages, search_stream) ship in a follow-up.",
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => ({
      content: [{ type: "text" as const, text: "pong" }],
    }),
  );

  return server;
}
