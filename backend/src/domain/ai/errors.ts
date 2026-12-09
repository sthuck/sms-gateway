/**
 * Sender AI opt-out validation / constraint failures (not infrastructure).
 * HTTP adapters map these to problem+json; never use for DB/network faults.
 */

export type AiOptoutErrorCode =
  | "invalid_request"
  | "not_found"
  | "conflict"
  /** Per-owner opt-out list cap (MAX_AI_OPTOUTS_PER_OWNER). Not a rate limit. */
  | "ai_optout_limit";

export type AiOptoutFieldError = {
  path: string;
  message: string;
};

export class AiOptoutError extends Error {
  readonly code: AiOptoutErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly errors?: AiOptoutFieldError[] | undefined;

  constructor(
    code: AiOptoutErrorCode,
    status: number,
    message: string,
    options?: {
      retryable?: boolean;
      errors?: AiOptoutFieldError[];
    },
  ) {
    super(message);
    this.name = "AiOptoutError";
    this.code = code;
    this.status = status;
    this.retryable = options?.retryable ?? false;
    this.errors = options?.errors;
  }
}
