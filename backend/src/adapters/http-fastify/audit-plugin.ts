import type { FastifyInstance } from "fastify";
import fp from "fastify-plugin";
import type { ExportAuditEntries, ListAuditEntries } from "../../application/use-cases/index.js";
import type { AuditRepository } from "../../ports/outbound/audit-repository.js";

export type AuditUseCases = {
  listAuditEntries: ListAuditEntries | null;
  exportAuditEntries: ExportAuditEntries | null;
};

declare module "fastify" {
  interface FastifyInstance {
    auditUseCases: AuditUseCases | null;
    auditRepository: AuditRepository | null;
  }
}

export type AuditPluginOptions = {
  useCases?: AuditUseCases | null | undefined;
  repository?: AuditRepository | null | undefined;
};

async function auditPluginImpl(app: FastifyInstance, opts: AuditPluginOptions): Promise<void> {
  app.decorate("auditUseCases", opts.useCases ?? null);
  app.decorate("auditRepository", opts.repository ?? null);
}

export const auditPlugin = fp(auditPluginImpl, {
  name: "audit-plugin",
  fastify: "5.x",
});
