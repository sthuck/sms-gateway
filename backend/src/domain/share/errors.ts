/**
 * Share protocol / validation / constraint failures (not infrastructure).
 * HTTP adapters map these to problem+json; never use for DB/network faults.
 */
export type ShareErrorCode =
  | "invalid_request"
  | "not_found"
  /** Shared-stream page read budget (120/min). */
  | "rate_limited"
  /** Live shares (pending + active) on one stream (MAX_SHARES_PER_STREAM). */
  | "share_limit_per_stream"
  /** Non-expired pending invites across an owner's streams. */
  | "share_limit_pending_owner"
  /** Invite create attempts per owner per hour (SHARE_INVITES_PER_HOUR). */
  | "invite_rate_limited";

export type ShareFieldError = {
  path: string;
  message: string;
};

const RETRYABLE_BY_DEFAULT: ReadonlySet<ShareErrorCode> = new Set([
  "rate_limited",
  "share_limit_per_stream",
  "share_limit_pending_owner",
  "invite_rate_limited",
]);

export class ShareError extends Error {
  readonly code: ShareErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly retryAfterSec?: number | undefined;
  readonly errors?: ShareFieldError[] | undefined;

  constructor(
    code: ShareErrorCode,
    status: number,
    message: string,
    options?: {
      retryable?: boolean;
      retryAfterSec?: number;
      errors?: ShareFieldError[];
    },
  ) {
    super(message);
    this.name = "ShareError";
    this.code = code;
    this.status = status;
    this.retryable = options?.retryable ?? RETRYABLE_BY_DEFAULT.has(code);
    this.retryAfterSec = options?.retryAfterSec;
    this.errors = options?.errors;
  }
}
