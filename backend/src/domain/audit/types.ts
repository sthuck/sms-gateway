export const AUDIT_ACTOR_TYPES = ["owner_session", "pat", "device", "grantee"] as const;
export type AuditActorType = (typeof AUDIT_ACTOR_TYPES)[number];

export const AUDIT_TARGET_TYPES = ["owner_access_token", "stream_share", "device"] as const;
export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number];

export const DEFAULT_AUDIT_LIST_LIMIT = 50;
export const MAX_AUDIT_LIST_LIMIT = 200;
export const AUDIT_EXPORT_MAX_ROWS = 50_000;

/** Server-enforced floor so a bad config cannot wipe the log. */
export const AUDIT_RETENTION_DAYS_MIN = 30;
export const AUDIT_RETENTION_DAYS_DEFAULT = 365;

export const AUDIT_CSV_COLUMNS = [
  "id",
  "occurred_at",
  "actor_type",
  "actor_id",
  "action",
  "stream_id",
  "message_count",
  "target_type",
  "target_id",
  "ip",
  "user_agent",
  "metadata",
] as const;
