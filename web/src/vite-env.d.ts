/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string;
  /** Placeholder until Android release publishes a real APK URL (STH Android release). */
  readonly VITE_APK_DOWNLOAD_URL?: string;
  /** `true` shows the AI / hybrid stream mode placeholder (default off). */
  readonly VITE_STREAMS_AI_ENABLED?: string;
  /** `true` enables stream sharing UI and share API calls (default off until STH-70 lands). */
  readonly VITE_STREAM_SHARING_ENABLED?: string;
  /** `true` shows the AI opt-out settings page and its nav link (default off). */
  readonly VITE_AI_ENABLED?: string;
  /** Release tag shown in the footer; `dev` or `dev-<sha>` when unset (see vite.config.ts). */
  readonly VITE_APP_VERSION?: string;
  /** CSRF double-submit cookie name (default `sms_csrf`). */
  readonly VITE_CSRF_COOKIE_NAME?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
