import type { Logger } from "pino";
import type { Pool } from "pg";
import {
  AUDIT_RETENTION_DAYS_DEFAULT,
  AUDIT_RETENTION_DAYS_MIN,
} from "../../../domain/audit/index.js";
import { purgeAuditLogBatch } from "../../db-postgres/audit-repository.js";

export const AUDIT_RETENTION_QUEUE = "audit.retention";
/** Daily at 03:15 UTC. */
export const AUDIT_RETENTION_CRON = "15 3 * * *";

export type RunAuditRetentionOptions = {
  pool: Pool;
  log: Logger;
  /** Already-clamped retention days from config. */
  retentionDays: number;
  batchSize?: number;
  /** Max batches per run (safety). */
  maxBatches?: number;
  now?: () => Date;
};

/**
 * Purge audit rows older than the retention cutoff via SECURITY DEFINER
 * `app.purge_audit_log` under SET ROLE `sms_audit_retention` (STH-113).
 * Direct DELETE by sms_app remains revoked; EXECUTE is not granted to sms_app.
 */
export async function runAuditRetention(options: RunAuditRetentionOptions): Promise<{
  deleted: number;
  cutoff: Date;
  retentionDays: number;
}> {
  const retentionDays = Math.max(AUDIT_RETENTION_DAYS_MIN, options.retentionDays);
  const now = options.now?.() ?? new Date();
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
  const batchSize = options.batchSize ?? 1000;
  const maxBatches = options.maxBatches ?? 1000;

  let deleted = 0;
  for (let i = 0; i < maxBatches; i += 1) {
    const n = await purgeAuditLogBatch(options.pool, cutoff, batchSize);
    deleted += n;
    if (n < batchSize) break;
  }

  options.log.info(
    {
      deleted,
      cutoff: cutoff.toISOString(),
      retentionDays,
      floor: AUDIT_RETENTION_DAYS_MIN,
      defaultDays: AUDIT_RETENTION_DAYS_DEFAULT,
    },
    "audit retention purge completed",
  );

  return { deleted, cutoff, retentionDays };
}
