/** Pending invite lifetime (design: 14 days). */
export const SHARE_INVITE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/** Live shares (non-expired pending + active) per stream. */
export const MAX_SHARES_PER_STREAM = 10;

/** Non-expired pending invites across all of an owner's streams. */
export const MAX_PENDING_SHARES_PER_OWNER = 25;

/** Invite create attempts per owner per rolling hour (`rate_limit_buckets`). */
export const SHARE_INVITES_PER_HOUR = 20;
export const SHARE_INVITE_WINDOW_SEC = 3600;

/** Shared-stream page reads per viewer per minute (`rate_limit_buckets`). */
export const SHARE_READS_PER_MINUTE = 120;
export const SHARE_READ_WINDOW_SEC = 60;

/** Cheap shape check; server remains authoritative. */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeInviteEmail(raw: unknown): string {
  if (typeof raw !== "string" || raw.includes("\u0000")) {
    throw new Error("invalid");
  }
  const email = raw.trim().toLowerCase();
  if (email.length < 3 || email.length > 320 || !EMAIL_RE.test(email)) {
    throw new Error("invalid");
  }
  return email;
}

/**
 * Uniform POST /shares 201 body (STH-70 / STH-84).
 * Built purely from the request + computed timestamps — never from a stored row.
 * Omits `id` so created vs existing cannot be distinguished.
 */
export type UniformInviteBody = {
  stream_id: string;
  invitee_email: string;
  status: "pending";
  invited_at: string;
  expires_at: string;
  accepted_at: null;
  ended_at: null;
  last_read_at: null;
};

export function buildUniformInviteBody(input: {
  streamId: string;
  /** Already normalised (trimmed + lowercased). */
  inviteeEmail: string;
  now: Date;
  expiresAt: Date;
}): UniformInviteBody {
  return {
    stream_id: input.streamId,
    invitee_email: input.inviteeEmail,
    status: "pending",
    invited_at: input.now.toISOString(),
    expires_at: input.expiresAt.toISOString(),
    accepted_at: null,
    ended_at: null,
    last_read_at: null,
  };
}
