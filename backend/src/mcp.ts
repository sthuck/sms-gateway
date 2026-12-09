import { createLogger } from "./logger.js";
import { buildMcpApp, loadMcpConfig } from "./adapters/mcp/index.js";

/**
 * MCP server entrypoint (STH-92 / STH-34).
 *
 * Streamable HTTP at POST /mcp. Auth is owner PAT only: the process forwards
 * Authorization to the REST API and holds no DB access. Tools:
 * list_streams, get_stream_messages, search_stream.
 */
async function main(): Promise<void> {
  const config = loadMcpConfig();
  const log = createLogger(config.LOG_LEVEL);
  const app = await buildMcpApp(config);

  await app.listen({ host: config.HOST, port: config.PORT });

  log.info(
    {
      role: "mcp",
      nodeEnv: config.NODE_ENV,
      host: config.HOST,
      port: config.PORT,
      publicUrl: config.mcpPublicUrl,
      apiInternalUrl: config.apiInternalUrl,
      allowedOriginCount: config.allowedOrigins.length,
    },
    "mcp listening",
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, "mcp shutting down");
    try {
      await app.close();
    } catch (err) {
      log.error(
        { err: err instanceof Error ? err.message : "shutdown_error" },
        "mcp shutdown error",
      );
    }
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
}

void main().catch((err: unknown) => {
  // Startup failures only — never log env blobs that might contain secrets.
  const message = err instanceof Error ? err.message : "mcp_start_failed";
  console.error(JSON.stringify({ level: "error", msg: "mcp failed to start", err: message }));
  process.exit(1);
});
