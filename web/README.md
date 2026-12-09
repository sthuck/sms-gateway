# Web UI

Minimal React (Vite + TypeScript) owner UI for SMS Gateway (Linear **STH-16**).

**Part A:** scaffold, OIDC login, device pairing.

**Part B:** inbox (list, search, message detail + delete), devices list (rename,
revoke), personal access tokens (create once / revoke), nav + home links.

**Part C (STH-25):** streams — list, stream builder with live match preview,
stream detail (member messages, backfill status, edit/delete).

## Same-origin API (cookies + CSRF)

The browser talks to `/v1/*` on the **same origin** as the SPA. Session
(`sms_session`, httpOnly) and CSRF (`sms_csrf`) cookies from the backend login
callback therefore apply to API calls; unsafe methods send `X-CSRF-Token` from
the CSRF cookie. Locally, Vite proxies `/v1` → `http://127.0.0.1:8080`. In
production, serve the built static assets and the API behind one host (e.g.
`https://sms.example.com`). Set `OIDC_REDIRECT_URI` and `PUBLIC_BASE_URL` to
that same origin (local Vite: `http://localhost:5173/...`).

## Local run

```bash
# From repo root (Postgres + API already running; see docs/local-dev.md)
pnpm install
pnpm --filter @sms-gateway/web dev
# http://localhost:5173
```

For OIDC through the Vite host, point the backend at the proxied callback:

```bash
OIDC_REDIRECT_URI=http://localhost:5173/v1/auth/callback
PUBLIC_BASE_URL=http://localhost:5173/
CORS_ALLOWED_ORIGINS=http://localhost:5173
```

(Authentik dev blueprint already allows `http://localhost:5173/v1/auth/callback`.)

```bash
pnpm --filter @sms-gateway/web typecheck
pnpm --filter @sms-gateway/web lint
pnpm --filter @sms-gateway/web test
pnpm --filter @sms-gateway/web build
```

## Config (no secrets in the bundle)

| Variable                      | Purpose                                                                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_API_BASE_URL`           | Optional absolute API origin. Leave empty for same-origin / Vite proxy.                                                                     |
| `VITE_APK_DOWNLOAD_URL`       | Optional APK / install-instructions URL. **Placeholder until Android release publishes one** — do not invent a URL.                         |
| `VITE_DEV_API_PROXY`          | Dev-only proxy target (default `http://127.0.0.1:8080`).                                                                                    |
| `VITE_STREAMS_AI_ENABLED`     | `true` reveals the AI / hybrid stream mode placeholder in the builder. Off by default (AI classification is not implemented).               |
| `VITE_STREAM_SHARING_ENABLED` | `true` enables the stream sharing UI and calls the owner share endpoints. Off by default until the backend endpoints (STH-70) are deployed. |
| `VITE_CSRF_COOKIE_NAME`       | CSRF double-submit cookie name read for unsafe API calls (default `sms_csrf`).                                                              |

## Pairing page

1. `POST /v1/pairing-codes` (MFA session enforced by the backend).
2. Show QR (`qr_payload`) + short code + countdown to `expires_at`.
3. Poll `GET /v1/devices` (newest-first first page) every ~2.5s; a new active
   device id → success. Baseline known ids follow `next_cursor` until null.
4. Expired / regenerate / MFA `401 mfa_required` are shown in-page.

## Inbox, devices, tokens

- **Inbox** — `GET /v1/messages` with filters; opaque `next_cursor` pagination.
  Body search may return a short page with more cursor pages — use **Keep
  searching** while `next_cursor` is set.
- **Devices** — `GET /v1/devices` with `limit`/`cursor`/`next_cursor` (**Load
  more**), rename (`PATCH`), revoke (`POST …/revoke`).
- **Tokens** — list/create/revoke; the secret is shown once in-page (not stored in
  the browser).

## Streams

Routes: `/streams`, `/streams/new`, `/streams/:streamId`, `/streams/:streamId/edit`.
The app uses React Router's data router (`createBrowserRouter`); streams pages load data
in route **loaders**, save/delete through route **actions**, and use **fetchers** for
"Load more" and backfill polling. Loaders run outside React, so they use
`api/route-client.ts`; a `401` there is forwarded to `AuthProvider` and clears the
session like any other call (5xx never does).

- **List** — name, mode and backfill status badge (`pending`/`running`/`completed`/`failed`).
  No per-stream counts (the API has no such field).
- **Builder** — name plus conditions. The top-level `rules_json` array is an implicit AND;
  nested AND/OR groups are supported up to the API limits (depth 8, 64 nodes). Leaf types:
  `sender_equals`, `sender_prefix`, `sender_regex`, `body_keyword`, `body_regex`, `device`,
  `sim_slot`. Pure logic lives in `src/streams/` (`rules.ts` immutable path updates,
  `error-paths.ts` API error path mapping, `latest-wins.ts` debounce + latest-wins).
- **Live preview** — `POST /v1/streams:preview` is scheduled from rule change handlers
  (350 ms debounce, newest request wins, stale responses ignored). 400 problem+json
  `errors[]` (e.g. `rules_json[0].pattern`) render inline next to the offending input.
  Incomplete drafts (blank fields) are not sent. Superseded requests are aborted
  (`AbortSignal` through the API client), the summary is announced via an `aria-live` region,
  and stale matches are dimmed while a newer request is pending (cleared on failure).
- **Detail** — member messages via `GET /v1/streams/{id}/messages` (cursor, **Load more**;
  **Refresh** keeps loaded pages when the new first page leaves no gap), edit, delete (with
  confirm). While `backfill_status` is `pending`/`running` the page polls
  `GET /v1/streams/{id}`: 2 s, backing off to 30 s, paused in background tabs, stopped on 404
  or after 30 polls (a "Check again" button resumes). Only the status is shown, there is no
  progress percentage. Network errors in polls and saves never replace the page or lose the
  draft; only a 401 does anything special.
- **Sign-in return** — `RequireAuth` passes the wanted path to `/login`; it is kept in
  `sessionStorage` (path only, same-origin check) across the OIDC redirect and consumed by the
  `/` route loader.

## Stream sharing (STH-75, behind `VITE_STREAM_SHARING_ENABLED`)

With the flag off (default) nothing share-related renders and no share endpoint is called.
With it on (owner-only, session-only; 403 and other problem+json errors show inline):

- **Stream page** — a "Share" button opens a dialog with an email field, a note that the
  recipient will see the stream's messages including any codes, and a note that no email is
  sent (send the person the app URL). There is no history choice and no masking toggle. The
  dialog shows the same success text for every invite and never mentions accounts, because
  `POST /v1/streams/{id}/shares` is uniform by contract.
- **Share list** — email, status (pending/active/declined/revoked/expired, exactly as the server
  returns it; `expired` is computed by the server on read, so the UI never derives it from
  `expires_at`) and last viewed, with Cancel invite / Revoke (confirm) for pending and active
  shares.
- **Rule editor** — a banner "Changing rules changes what N people see" when the stream has
  active shares.

Calls go through the route loaders/actions (`streams/share-actions.ts`, `streams/loaders.ts`)
via the existing client and CSRF handling; `streamRoutes(api, { sharingEnabled })` only
registers the share routes when enabled. Tests mock the client; there are no runtime mocks.

## Shared with me (STH-76, behind `VITE_STREAM_SHARING_ENABLED`)

With the flag on, grantees get:

- A **Shared with me** nav item (`/shared`) with a badge for pending invites that can still be
  accepted (`status: pending`; past-expiry invites arrive as `expired`). The count comes from the
  app layout loader and refreshes after every accept, decline or leave; a page left open does not
  flip an invite to expired until the next refetch.
- **`/shared`**: pending invites (Accept / Decline), accepted shares (Open, Leave with confirm) and
  expired invites for context. Actions are route actions on fetchers, so the list and badge
  update without a reload; a 404 (expired or withdrawn) shows a friendly inline message.
- **Streams list**: streams shared with the user (`shared: true`) appear with "Shared by
  <owner>" and no mode or backfill details.
- **Read-only view** (`/streams/:id` for a shared stream): banner "Shared by <owner> — read-only",
  messages through the normal stream messages endpoint with infinite scroll (an
  `IntersectionObserver` sentinel plus a Load more fallback). It never shows rules, device, SIM,
  match info, edit, delete or sharing controls.
- A **404** on a stream (revoked, declined or expired share, or a deleted stream) shows a friendly
  "No longer shared" state instead of an error page.

With the flag off, shared streams are filtered out of the list, `/shared` is not registered and
no grantee endpoint is called.

## AI opt-outs (STH-29)

`/settings/ai-optouts` (nav: **AI opt-outs**) manages the owner's sender opt-outs through
`/v1/ai-optouts` (session/JWT only; the cookie + CSRF client is used). The page lists opt-outs
(pattern plus the server's match key), adds one with a form, and removes one (with a confirm).
Server field errors (`400 invalid_request`, `409 conflict` for a duplicate, `400 ai_optout_limit`
for the 100-per-owner cap) carry `errors[].path: "pattern"` and show inline at the input. The list
is unpaginated by contract. A failed load shows an inline error with a retry, and an empty list
shows an explanatory empty state. Code lives in `src/ai-optouts/` (loader, actions, small
components) and `src/pages/AiOptoutsPage.tsx`.

## API & MCP docs (STH-115)

`/docs` (nav: **API & MCP**, also linked from the Tokens page) explains how to create a PAT, call
the API with curl (list streams, read messages, cursor paging, `q` search, `order=sequence`
resume) and connect MCP clients. Everything is copyable and uses the `<YOUR_TOKEN>` placeholder.
The base URL is `window.location.origin`.

- **API reference** is generated at build time from `docs/contracts/user-api.yaml` by the Vite
  plugin in `vite-plugins/contract-docs.ts` (virtual module `virtual:api-reference`, parsed with
  the `yaml` dev dependency) and lazy-loaded with `React.lazy`, so it is a separate chunk.
- **MCP tools** (names, REST backing, one-line descriptions) are parsed from the Tools table in
  `docs/mcp.md` (virtual module `virtual:mcp-tools`). The curl and config snippets live in
  `src/api-docs/snippets.ts`.
- The Docker web build copies those two docs files into the build stage (`backend/Dockerfile`).

## Audit log (STH-98)

`/audit` (nav: **Audit**) shows `GET /v1/audit` (session/JWT only, keyset cursor). Filters
(`action`, `actor_type`, `stream_id`, `from`, `to`, with repeated keys for several values) live in
the URL, so the route loader reads them and a filtered view is shareable. A `400` puts each
`errors[].path` inline at its filter. **Load more** fetches the next page through a fetcher against
`/audit/more`. `ip` and `user_agent` are `null` for rows not done by the owner (grantee actions) and
show as "hidden"; a null target shows as a dash.

- **Export** (`CSV`, `JSON`) fetches `GET /v1/audit/export?format=…` with the current filters
  through the client (`getBlob`), reads `X-Audit-Export-Truncated` / `X-Audit-Export-Max-Rows`, then
  saves a file. JSON is newline-delimited (one object per line). A capped export shows a notice.
- **Revoke** is one click (after a confirm) for personal access tokens
  (`DELETE /v1/tokens/{id}`) and stream shares (`DELETE /v1/streams/{stream_id}/shares/{id}`, the
  `stream_id` comes from the entry) only; devices, agents and OAuth are not revokable here. A 404
  shows "already revoked". The list reloads after a revoke.

Session boot uses `GET /v1/auth/me`; server/network errors during boot show
**Retry** without clearing an existing session (401 still means sign-in required).

## Deploy

`backend/Dockerfile` builds `web/dist` and bundles it at `/app/web-dist`, which
the Fastify API serves on the same origin when `WEB_DIST_DIR` is set.
`deploy/helm/sms-gateway` configures `config.WEB_DIST_DIR=/app/web-dist` on the
API Deployment by default (set `config.WEB_DIST_DIR=""` to run API-only). Build
standalone static output anytime with `pnpm --filter @sms-gateway/web build`
(`web/dist`).
