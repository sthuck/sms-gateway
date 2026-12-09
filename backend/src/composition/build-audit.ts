import type { Pool } from "pg";
import { ExportAuditEntries } from "../application/use-cases/export-audit-entries.js";
import { ListAuditEntries } from "../application/use-cases/list-audit-entries.js";
import { PgAuditRepository } from "../adapters/db-postgres/audit-repository.js";
import type { AuditUseCases } from "../adapters/http-fastify/audit-plugin.js";
import type { AuditRepository } from "../ports/outbound/audit-repository.js";

export type AuditStack = {
  repository: AuditRepository | null;
  useCases: AuditUseCases;
};

export function buildAuditStack(input: { pool: Pool | null }): AuditStack {
  if (!input.pool) {
    return {
      repository: null,
      useCases: { listAuditEntries: null, exportAuditEntries: null },
    };
  }
  const repository = new PgAuditRepository(input.pool);
  return {
    repository,
    useCases: {
      listAuditEntries: new ListAuditEntries({ audit: repository }),
      exportAuditEntries: new ExportAuditEntries({ audit: repository }),
    },
  };
}
