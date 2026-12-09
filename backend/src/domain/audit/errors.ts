export type AuditErrorCode = "invalid_request";

export type AuditFieldError = {
  path: string;
  message: string;
};

export class AuditError extends Error {
  readonly code: AuditErrorCode;
  readonly status: number;
  readonly retryable: boolean;
  readonly errors?: AuditFieldError[];

  constructor(
    code: AuditErrorCode,
    status: number,
    message: string,
    options?: { retryable?: boolean; errors?: AuditFieldError[] },
  ) {
    super(message);
    this.name = "AuditError";
    this.code = code;
    this.status = status;
    this.retryable = options?.retryable ?? false;
    if (options?.errors) this.errors = options.errors;
  }
}
