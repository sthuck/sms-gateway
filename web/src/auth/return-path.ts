const STORAGE_KEY = "sms_gateway_return_path";
/** An abandoned sign-in must not redirect a much later visit. */
export const RETURN_PATH_TTL_MS = 15 * 60 * 1000;

function hasUnsafeCharacter(path: string): boolean {
  return [...path].some((char) => {
    const code = char.charCodeAt(0);
    return code <= 0x20 || code === 0x7f || char === "\\";
  });
}

/**
 * Same-origin app paths only. Rejects protocol-relative URLs, control characters and whitespace
 * (the URL parser strips tabs and newlines, which could turn `/\t/evil` into `//evil`), and the
 * login page itself.
 */
export function isSafeReturnPath(
  path: unknown,
  origin: string = window.location.origin,
): path is string {
  if (
    typeof path !== "string" ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    hasUnsafeCharacter(path) ||
    path === "/login" ||
    path.startsWith("/login?") ||
    path.startsWith("/login/")
  ) {
    return false;
  }
  try {
    return new URL(path, origin).origin === origin;
  } catch {
    return false;
  }
}

/**
 * Remember where to go after the full-page OIDC round trip (a path, never a credential).
 * Without a safe path, any older remembered one is cleared.
 */
export function rememberReturnPath(
  path: unknown,
  storage: Storage = sessionStorage,
  now: number = Date.now(),
): void {
  if (isSafeReturnPath(path)) {
    storage.setItem(STORAGE_KEY, JSON.stringify({ path, expiresAt: now + RETURN_PATH_TTL_MS }));
  } else {
    storage.removeItem(STORAGE_KEY);
  }
}

/** One-shot read of the remembered path; expired or malformed entries yield `null`. */
export function takeReturnPath(
  storage: Storage = sessionStorage,
  now: number = Date.now(),
): string | null {
  const raw = storage.getItem(STORAGE_KEY);
  storage.removeItem(STORAGE_KEY);
  if (!raw) return null;
  try {
    const { path, expiresAt } = JSON.parse(raw) as { path?: unknown; expiresAt?: unknown };
    if (typeof expiresAt !== "number" || expiresAt < now) return null;
    return isSafeReturnPath(path) ? path : null;
  } catch {
    return null;
  }
}

/** The `from` location state RequireAuth attaches when it redirects to login. */
export function returnPathFromState(state: unknown): string | null {
  const from = (state as { from?: unknown } | null)?.from;
  return isSafeReturnPath(from) ? from : null;
}
