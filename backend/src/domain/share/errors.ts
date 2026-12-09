/**
 * Share protocol / validation / constraint failures (not infrastructure).
 * HTTP adapters map these to problem+json; never use for DB/network faults.
 */
export type ShareErrorCode = "invalid_request" | "not_found" | "rate_limited";

export class ShareError extends Error {
  readonly code: ShareErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly retryAfterSec?: number | undefined;

  constructor(
    code: ShareErrorCode,
    status: number,
    message: string,
    options?: { retryable?: boolean; retryAfterSec?: number },
  ) {
    super(message);
    this.name = "ShareError";
    this.code = code;
    this.status = status;
    this.retryable = options?.retryable ?? code === "rate_limited";
    this.retryAfterSec = options?.retryAfterSec;
  }
}
