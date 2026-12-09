/// <reference types="vitest/config" />
import { execSync } from "node:child_process";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { contractDocsPlugin } from "./vite-plugins/contract-docs";

const apiProxyTarget = process.env.VITE_DEV_API_PROXY ?? "http://127.0.0.1:8080";

/**
 * `VITE_APP_VERSION` when set (release builds pass the tag), else `dev-<short git sha>`, else
 * plain `dev` when git or a checkout is unavailable (for example inside a Docker build).
 */
function resolveBuildVersion(explicit: string | undefined): string {
  const given = explicit?.trim();
  if (given) return given;
  try {
    const sha = execSync("git rev-parse --short HEAD", {
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    })
      .toString()
      .trim();
    if (/^[0-9a-f]{4,40}$/.test(sha)) return `dev-${sha}`;
  } catch {
    // No git: fall through to plain `dev`.
  }
  return "dev";
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  return {
    plugins: [react(), contractDocsPlugin()],
    define: {
      "import.meta.env.VITE_APP_VERSION": JSON.stringify(
        resolveBuildVersion(process.env.VITE_APP_VERSION ?? env.VITE_APP_VERSION),
      ),
    },
    server: {
      port: 5173,
      proxy: {
        // Same-origin /v1 in dev so session + CSRF cookies stick to the Vite host.
        "/v1": {
          target: apiProxyTarget,
          changeOrigin: true,
        },
      },
    },
    test: {
      environment: "jsdom",
      globals: true,
      setupFiles: ["./src/test/setup.ts"],
    },
  };
});
