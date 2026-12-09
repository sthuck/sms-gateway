const STORAGE_KEY = "sms_gateway_return_path";

/** Same-origin app paths only; rejects protocol-relative URLs and the login page itself. */
export function isSafeReturnPath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.startsWith("/") &&
    !path.startsWith("//") &&
    !path.includes("\\") &&
    path !== "/login" &&
    !path.startsWith("/login?") &&
    !path.startsWith("/login/")
  );
}

/** Remember where to go after the full-page OIDC round trip (a path, never a credential). */
export function rememberReturnPath(path: unknown, storage: Storage = sessionStorage): void {
  if (isSafeReturnPath(path)) storage.setItem(STORAGE_KEY, path);
}

/** One-shot read of the remembered path. */
export function takeReturnPath(storage: Storage = sessionStorage): string | null {
  const path = storage.getItem(STORAGE_KEY);
  storage.removeItem(STORAGE_KEY);
  return isSafeReturnPath(path) ? path : null;
}

/** The `from` location state RequireAuth attaches when it redirects to login. */
export function returnPathFromState(state: unknown): string | null {
  const from = (state as { from?: unknown } | null)?.from;
  return isSafeReturnPath(from) ? from : null;
}
