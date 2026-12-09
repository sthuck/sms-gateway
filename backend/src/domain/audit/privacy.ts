import type { AuditActorType } from "./types.js";

/**
 * Null IP / user-agent on audit rows whose actor is not the viewing owner
 * (STH-30 DMA). Owners keep client hints for their own `owner_session`,
 * `pat`, and `device` actions; `grantee` rows (share.accept/decline/leave/read
 * and any other grantee-acted event) always return `ip` / `user_agent` as null
 * on list and export. Stored values are not deleted.
 */
export function redactForeignActorClientHints<
  T extends { actorType: AuditActorType; ip: string | null; userAgent: string | null },
>(entry: T): T {
  if (entry.actorType === "grantee") {
    return { ...entry, ip: null, userAgent: null };
  }
  return entry;
}
