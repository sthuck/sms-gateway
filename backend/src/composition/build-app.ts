import Fastify, { LogController, type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import type { Pool } from "pg";
import { toFastifyTrustProxy, type Config } from "../config.js";
import type { AccessHeadersMap } from "../domain/access-headers.js";
import { buildLoggerOptions, isProbePath, sanitizeUrl } from "../logger.js";
import { healthRoutes } from "../routes/health.js";
import { createPool } from "../adapters/db-postgres/pool.js";
import {
  authPlugin,
  authRoutes,
  devicePlugin,
  deviceRoutes,
  messageRoutes,
  pairingCodeRoutes,
  rawBodyPlugin,
  sendProblem,
  aiOptoutPlugin,
  aiOptoutRoutes,
  auditPlugin,
  auditRoutes,
  streamPlugin,
  streamRoutes,
  tokenRoutes,
  webStaticPlugin,
  type AiOptoutUseCases,
  type AuditUseCases,
  type AuthPluginOptions,
  type DeviceUseCases,
  type StreamUseCases,
} from "../adapters/http-fastify/index.js";
import type { DeviceAuthConfig } from "../adapters/device-crypto/config.js";
import type { IngestConfig } from "../adapters/ingest/index.js";
import type { BodyCodec } from "../ports/outbound/body-codec.js";
import type { AuditRepository } from "../ports/outbound/audit-repository.js";
import type { QueuePublisher } from "../ports/outbound/queue-publisher.js";
import { buildAiOptoutStack } from "./build-ai-optout.js";
import { buildAuditStack } from "./build-audit.js";
import { buildAuthStack } from "./build-auth.js";
import { buildDeviceStack } from "./build-device.js";
import { buildEncryptionStack } from "./build-encryption.js";
import { buildStreamStack } from "./build-streams.js";

export type BuildAppOptions = {
  pool?: Pool | null;
  auth?: Partial<AuthPluginOptions>;
  deviceAuth?: DeviceAuthConfig | null;
  deviceUseCases?: DeviceUseCases | null;
  streamUseCases?: StreamUseCases | null;
  aiOptoutUseCases?: AiOptoutUseCases | null;
  auditUseCases?: AuditUseCases | null;
  auditRepository?: AuditRepository | null;
  queuePublisher?: QueuePublisher | null;
  ingest?: IngestConfig;
  /** Override body codec (tests). When omitted, built from encryption config. */
  bodyCodec?: BodyCodec;
  /** Optional directory of built web UI assets (`web/dist`) served by the API. */
  webDistDir?: string | null;
  /** Override client access headers (tests). */
  deviceAccessHeaders?: AccessHeadersMap | null;
  agentAccessHeaders?: AccessHeadersMap | null;
  /** Test-only destination that receives newline-delimited JSON log lines. */
  loggerDestination?: { write(chunk: string): void };
};

export async function buildApp(
  config: Config,
  options: BuildAppOptions = {},
): Promise<FastifyInstance> {
  const loggerOptions = buildLoggerOptions(config.LOG_LEVEL);
  const app = Fastify({
    logger: options.loggerDestination
      ? { ...loggerOptions, stream: options.loggerDestination }
      : loggerOptions,
    logController: new LogController({
      disableRequestLogging: (request) => isProbePath(request.url),
    }),
    requestIdHeader: "x-request-id",
    bodyLimit: 1_048_576,
    trustProxy: toFastifyTrustProxy(config.trustProxy),
  });

  // Extra guard: bind method + sanitized URL only — never raw bodies or headers.
  app.addHook("onRequest", async (request) => {
    request.log = request.log.child({
      req: {
        method: request.method,
        url: sanitizeUrl(request.url),
      },
    });
  });

  if (config.corsAllowedOrigins.length > 0) {
    const allowed = new Set(config.corsAllowedOrigins);
    await app.register(cors, {
      origin(origin, cb) {
        if (!origin || allowed.has(origin)) {
          cb(null, true);
          return;
        }
        cb(null, false);
      },
      credentials: true,
    });
  }

  const ownsPool = options.pool === undefined && Boolean(config.DATABASE_URL);
  const pool =
    options.pool !== undefined
      ? options.pool
      : config.DATABASE_URL
        ? createPool({ connectionString: config.DATABASE_URL })
        : null;

  if (ownsPool && pool) {
    app.addHook("onClose", async () => {
      await pool.end().catch(() => undefined);
    });
  }

  await app.register(rawBodyPlugin);

  const authConfig = options.auth?.config !== undefined ? options.auth.config : config.oidc;

  const agentAccessHeaders =
    options.agentAccessHeaders !== undefined
      ? options.agentAccessHeaders
      : config.clientAccess.agentHeaders;

  let authStack;
  try {
    authStack = await buildAuthStack({
      config: authConfig,
      pool,
      jwtVerifier: options.auth?.jwtVerifier,
      oidcProvider: options.auth?.oidcProvider,
      skipDiscovery: options.auth?.skipDiscovery ?? false,
      agentAccessHeaders,
    });
  } catch (err) {
    app.log.error(
      { err: err instanceof Error ? err.message : String(err) },
      "OIDC discovery failed at startup",
    );
    throw err;
  }

  await app.register(authPlugin, {
    config: authStack.config,
    pool,
    jwtVerifier: authStack.jwtVerifier,
    oidcProvider: authStack.oidcProvider,
    useCases: options.auth?.useCases ?? authStack.useCases,
    skipDiscovery: true,
  });

  const deviceConfig = options.deviceAuth !== undefined ? options.deviceAuth : config.deviceAuth;
  const queuePublisher = options.queuePublisher !== undefined ? options.queuePublisher : null;

  let encryptionStack;
  try {
    encryptionStack = buildEncryptionStack(
      options.bodyCodec
        ? { config: config.encryption, pool, bodyCodec: options.bodyCodec }
        : { config: config.encryption, pool },
    );
  } catch (err) {
    app.log.error(
      { err: err instanceof Error ? err.message : String(err) },
      "Encryption configuration failed at startup",
    );
    throw err;
  }

  const deviceAccessHeaders =
    options.deviceAccessHeaders !== undefined
      ? options.deviceAccessHeaders
      : config.clientAccess.deviceHeaders;

  const deviceStack = buildDeviceStack({
    config: deviceConfig,
    pool,
    queuePublisher,
    ingestConfig: options.ingest ?? config.ingest,
    bodyCodec: encryptionStack.bodyCodec,
    deviceAccessHeaders,
  });

  await app.register(devicePlugin, {
    config: deviceStack.config,
    useCases: options.deviceUseCases !== undefined ? options.deviceUseCases : deviceStack.useCases,
  });

  const streamStack = buildStreamStack({
    pool,
    queuePublisher,
    bodyCodec: encryptionStack.bodyCodec,
  });
  await app.register(streamPlugin, {
    useCases: options.streamUseCases !== undefined ? options.streamUseCases : streamStack.useCases,
  });

  // Opt-out phone normalisation defaults to IL (STH-111), independent of ingest.
  const aiOptoutStack = buildAiOptoutStack({ pool });
  await app.register(aiOptoutPlugin, {
    useCases:
      options.aiOptoutUseCases !== undefined ? options.aiOptoutUseCases : aiOptoutStack.useCases,
  });

  const auditStack = buildAuditStack({ pool });
  await app.register(auditPlugin, {
    useCases: options.auditUseCases !== undefined ? options.auditUseCases : auditStack.useCases,
    repository:
      options.auditRepository !== undefined ? options.auditRepository : auditStack.repository,
  });

  app.setErrorHandler((err, request, reply) => {
    const statusCode =
      typeof err === "object" && err && "statusCode" in err
        ? Number((err as { statusCode?: number }).statusCode)
        : 500;
    const instance = request.url.split("?")[0] ?? request.url;
    if (statusCode === 400) {
      return sendProblem(reply, "invalid_request", 400, "Malformed request", {
        instance,
      });
    }
    if (statusCode === 413) {
      return sendProblem(reply, "payload_too_large", 413, "Request body exceeds 1 MiB", {
        instance,
      });
    }
    request.log.error({ err: err instanceof Error ? err.message : String(err) }, "unhandled error");
    return sendProblem(reply, "internal_error", 500, "Unexpected error", {
      retryable: true,
      instance,
    });
  });

  await app.register(healthRoutes);
  await app.register(authRoutes);
  await app.register(pairingCodeRoutes);
  await app.register(deviceRoutes);
  await app.register(messageRoutes);
  await app.register(streamRoutes);
  await app.register(tokenRoutes);
  await app.register(aiOptoutRoutes);
  await app.register(auditRoutes);

  const webDistDir = options.webDistDir !== undefined ? options.webDistDir : config.webDistDir;
  if (webDistDir) {
    try {
      await app.register(webStaticPlugin, { rootDir: webDistDir });
    } catch (err) {
      app.log.error(
        { err: err instanceof Error ? err.message : String(err) },
        "Web static asset configuration failed at startup",
      );
      throw err;
    }
  }

  return app;
}
