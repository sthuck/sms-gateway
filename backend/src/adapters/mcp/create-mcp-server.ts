import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerStreamTools, type McpToolContext } from "./tools.js";

export const MCP_SERVER_NAME = "sms-gateway";
export const MCP_SERVER_VERSION = "0.1.0";

/**
 * Fresh MCP server instance (stateless: one per HTTP request).
 * Tools receive the caller's Authorization via `ctx` — never a shared token.
 */
export function createMcpServer(ctx: McpToolContext): McpServer {
  const server = new McpServer({
    name: MCP_SERVER_NAME,
    version: MCP_SERVER_VERSION,
  });

  registerStreamTools(server, ctx);
  return server;
}
