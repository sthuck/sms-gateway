/** Shown when no build-time version was provided (vite.config.ts normally fills one in). */
export const FALLBACK_APP_VERSION = "dev";

export function resolveAppVersion(raw: string | undefined): string {
  return raw?.trim() || FALLBACK_APP_VERSION;
}
