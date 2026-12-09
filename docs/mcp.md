# MCP server

The MCP process is a thin layer over the owner REST API. It holds no database
access of its own: tools forward the caller's owner PAT and return REST JSON.
Entrypoint: `backend/src/mcp.ts` (stateless Streamable HTTP at `POST /mcp`).

Share management (invite, accept, decline, leave, revoke) is **not** exposed
over MCP. See `docs/design/stream-sharing.md` and
`docs/adr/0004-stream-sharing.md`.

Managed OAuth stays **off**. There are no `/oauth/*`, well-known, DCR, or
consent paths on this process — only `/mcp` (plus `/healthz` / `/readyz`).

## Tools

| Tool | REST backing | Notes |
| --- | --- | --- |
| `list_streams` | `GET /v1/streams` | Own streams **and** streams shared with the caller. Shared items omit `rules_json` / `ai_prompt`. Limit `1..200` applies to the merged list (own first, then shared; no cursor). Shared `name` and `owner.display_name` / `owner.email` are returned under `untrusted_*` wrappers. |
| `get_stream_messages` | `GET /v1/streams/{id}/messages` | Owned or `active` shared stream. Passes through `order` / `cursor` / `limit`. Use `order=sequence` for agent resume/poll (STH-80). Limit `1..200`. Bodies → `untrusted_body`; senders → `untrusted_sender`. |
| `search_stream` | `GET /v1/streams/{id}/messages?q=` | Own streams only (STH-91). Same scan budget as inbox `q` (`q` max 200 chars). **Shared streams** return a tool error (`search_not_supported_for_shared_stream`). |

**UUID path guard.** `stream_id` must be a UUID before the API URL is built
(`assertPathUuid`); `..` / encoded-dot / slash values never reach the upstream
path.

**Stateless.** Each `POST /mcp` builds a fresh MCP server + transport and closes
both when the request finishes. There is no session id and no shared token
cache — tools always forward **this request's** `Authorization`.

## Auth

Authenticate with an owner PAT (`Authorization: Bearer smsg_pat_…`) on every
request. MCP checks the bearer **format** before reading the body (missing or
malformed → `401` with plain `WWW-Authenticate: Bearer`, no body parse). It then
forwards the header to the REST API for hash/expiry/revocation checks. Revoking
a PAT or a share takes effect on the next request.

Owner PATs receive the same read access as on the REST allow-list
(`GET /v1/streams`, `GET /v1/streams/{id}`, `GET /v1/streams/{id}/messages`,
plus the inbox allow-list). MCP never calls inbox or write routes.

Audit for stream reads happens in the REST layer. MCP does **not** add a
client-settable `channel=mcp` tag (deferred).

## Rate limit

MCP enforces bounded in-memory fixed-window limits (same decision shape as the
REST `consumeRateLimit` limiter: `limit` / `remaining` / `resetSec` /
`retryAfterSec`). Exceeding a budget returns HTTP `429` with `Retry-After`
(and `RateLimit-*` headers). Maps are LRU-capped and lazily swept.

| Bucket | When | Default | Key |
| --- | --- | --- | --- |
| Per-token | After a successful PAT probe (covers every authenticated `POST /mcp` request: `initialize`, `tools/list`, and all tool calls including `search_stream`) | 120 / 60 s | `mcp:pat:` + `sha256(token)` — raw token never stored/logged |
| Per-IP | Missing/malformed bearer, or any failed PAT probe (auth rejection or upstream probe failure) | 60 / 60 s | `mcp:ip:` + `request.ip` |

Helm refuses `mcp.replicaCount > 1` because these counters are per-process.
See `docs/schema.md` Limits.

## Tool-error mapping

| Upstream / condition | MCP surface |
| --- | --- |
| Missing / malformed / probe-rejected PAT | Transport **401** + `WWW-Authenticate: Bearer` |
| API 5xx / timeout / network during PAT probe | Transport **502** (5xx/unexpected) or **503** (timeout/network); also counts against the per-IP limiter |
| Tool call after a mid-flight revoke | Tool error text `Unauthorized` (not a second transport 401) |
| API 400 (e.g. shared + `q`) | Tool error (safe text; `search_not_supported_for_shared_stream` is explicit) |
| API 403 | Tool error `Forbidden` |
| API 404 | Tool error `Not found` |
| API 429 | Tool error `Rate limited. Retry after N seconds.` (from `Retry-After`) |
| API 5xx, timeout, network (during tool call) | Tool error `Upstream request failed` |
| Invalid `stream_id` (not a UUID) | Rejected by the MCP tool `inputSchema` (Zod UUID validation) before the handler runs; `GatewayApiClient.assertPathUuid` also guards the path (`Invalid stream_id: must be a UUID`). No upstream call is made. |

User input must never produce an HTTP 5xx from MCP.

## Logging

**Logged (safe):** method, sanitized URL path, request id, non-sensitive error
class/message, health probes.

**Never logged:** PAT / `Authorization`, SMS bodies, senders, pairing codes,
`CF-Access-*` headers / secrets, query `q` values, key material. See
`docs/adr/0003-logging-redaction.md`.

## Connect from MCP clients

Run the MCP process with `API_INTERNAL_URL` pointing at the API and
`MCP_PUBLIC_URL` set to the public base URL of MCP. Example local env:

```bash
MCP_PUBLIC_URL=http://127.0.0.1:8081 \
API_INTERNAL_URL=http://127.0.0.1:8080 \
pnpm --filter @sms-gateway/backend mcp
```

Production: enable the Helm `mcp` workload (`mcp.enabled=true`), set
`mcp.publicUrl`, and route Ingress `/mcp` to the MCP Service. Cloudflare Access
options for `/mcp` are in `docs/deployment-auth.md` (STH-93). Prefer
`MCP_TRUSTED_PROXIES` (hop count or CIDR list) over `TRUST_PROXY=true` —
production refuses boolean `true` without an explicit setting.

For browser-based clients that send an `Origin` header, set
`MCP_ALLOWED_ORIGINS` (comma-separated absolute origin URLs; empty by default).
Non-browser clients that omit `Origin` are allowed, while requests carrying an
unlisted `Origin` are rejected with `403 Origin not allowed`.

### MCP Inspector

```bash
npx @modelcontextprotocol/inspector
```

Connect to Streamable HTTP URL `http://127.0.0.1:8081/mcp` (or your public
`{MCP_PUBLIC_URL}/mcp`) and set:

```http
Authorization: Bearer smsg_pat_<uuid>_<secret>
```

### Claude Desktop / Claude Code

Example config fragment (replace the PAT and URL):

```json
{
  "mcpServers": {
    "sms-gateway": {
      "url": "https://sms.example.com/mcp",
      "headers": {
        "Authorization": "Bearer smsg_pat_<uuid>_<secret>"
      }
    }
  }
}
```

### Cursor

Same header-based Streamable HTTP shape:

```json
{
  "mcpServers": {
    "sms-gateway": {
      "url": "https://sms.example.com/mcp",
      "headers": {
        "Authorization": "Bearer smsg_pat_<uuid>_<secret>"
      }
    }
  }
}
```

### Generic header-based client

Any client that can POST JSON-RPC to Streamable HTTP with custom headers:

```http
POST /mcp HTTP/1.1
Host: sms.example.com
Authorization: Bearer smsg_pat_<uuid>_<secret>
Content-Type: application/json
Accept: application/json, text/event-stream
```

If the endpoint sits behind Cloudflare Access **option A** (service token), also
send:

```http
CF-Access-Client-Id: <access-client-id>
CF-Access-Client-Secret: <access-client-secret>
```

`CF-Access-*` headers are an edge layer only — never accepted as app auth and
never logged.
