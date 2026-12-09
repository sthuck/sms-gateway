/**
 * Share protocol / validation / constraint failures (not infrastructure).
 * HTTP adapters map these to problem+json; never use for DB/network faults.
 */
export type ShareErrorCode = "invalid_request";

export class ShareError extends Error {
  readonly code: ShareErrorCode;
  readonly status: number;
  readonly retryable = false;

  constructor(code: ShareErrorCode, status: number, message: string) {
    super(message);
    this.name = "ShareError";
    this.code = code;
    this.status = status;
  }
}
