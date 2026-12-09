import { resolveAppVersion } from "./app-version";

/**
 * Runtime config (build-time Vite env only — no secrets).
 *
 * VITE_API_BASE_URL: empty = same origin (prod + Vite proxy). Set only if the
 * API is on a different origin and CORS + cookie domain are configured.
 *
 * VITE_APK_DOWNLOAD_URL: placeholder until the Android release ticket publishes
 * a real download URL. Leave unset to show install-instructions placeholder.
 *
 * VITE_STREAMS_AI_ENABLED: "true" reveals the AI / hybrid stream mode placeholder in the stream
 * builder. Off by default; AI classification is not implemented server-side yet.
 *
 * VITE_STREAM_SHARING_ENABLED: "true" shows the stream sharing UI (Share dialog, share list,
 * rule-editor banner) and calls the owner share endpoints. Off by default until the backend
 * share endpoints (STH-70) are deployed; with it off, no share endpoint is ever called.
 *
 * VITE_AI_ENABLED: "true" shows the AI opt-out settings page (nav link and route). Off by default;
 * with it off the route is not registered and no `/v1/ai-optouts` call is made.
 *
 * VITE_APP_VERSION: release tag shown in the footer (e.g. `v0.9.9`). When unset, vite.config.ts
 * falls back to `dev-<short git sha>`, or plain `dev` without git.
 */
export const config = {
  apiBaseUrl: (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/$/, ""),
  apkDownloadUrl: import.meta.env.VITE_APK_DOWNLOAD_URL?.trim() || null,
  pairingPollIntervalMs: 2500,
  streamSharingEnabled: import.meta.env.VITE_STREAM_SHARING_ENABLED?.trim() === "true",
  aiEnabled: import.meta.env.VITE_AI_ENABLED?.trim() === "true",
  appVersion: resolveAppVersion(import.meta.env.VITE_APP_VERSION),
  streamsAiEnabled: import.meta.env.VITE_STREAMS_AI_ENABLED?.trim() === "true",
  streamPreviewDebounceMs: 350,
  streamPreviewLimit: 200,
  streamPollIntervalMs: 2000,
  csrfCookieName: (import.meta.env.VITE_CSRF_COOKIE_NAME ?? "sms_csrf").trim() || "sms_csrf",
} as const;

export function apiUrl(path: string): string {
  const p = path.startsWith("/") ? path : `/${path}`;
  return `${config.apiBaseUrl}${p}`;
}
