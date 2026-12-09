import { ApiError } from "../api/client";

export const NETWORK_MESSAGE = "Could not reach the server. Check your connection and try again.";

export function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

/**
 * A user-facing message for failures that are not authentication problems: API errors and
 * network failures (`fetch` rejects with a `TypeError`). Anything else is a bug, so `null`.
 */
export function failureMessage(error: unknown): string | null {
  if (error instanceof ApiError) return error.message;
  if (error instanceof TypeError) return NETWORK_MESSAGE;
  return null;
}
