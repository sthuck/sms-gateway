import { createApiClient, type ApiClient } from "./client";

let unauthorizedHandler: (() => void) | null = null;
let client: ApiClient | null = null;

function getClient(): ApiClient {
  client ??= createApiClient({ onUnauthorized: () => unauthorizedHandler?.() });
  return client;
}

/**
 * API client for router loaders and actions, which run outside React and cannot read
 * `useAuth()`. A 401 is forwarded to the mounted `AuthProvider` so the session clears exactly
 * like it does for component-level calls.
 */
export const routeApi: ApiClient = {
  getBlob: (path, options) => getClient().getBlob(path, options),
  get: (path, options) => getClient().get(path, options),
  post: (path, body, options) => getClient().post(path, body, options),
  patch: (path, body, options) => getClient().patch(path, body, options),
  delete: (path, options) => getClient().delete(path, options),
};

/** Register the session-clearing handler; returns an unbind function. */
export function bindRouteApiUnauthorized(handler: () => void): () => void {
  unauthorizedHandler = handler;
  return () => {
    if (unauthorizedHandler === handler) unauthorizedHandler = null;
  };
}
