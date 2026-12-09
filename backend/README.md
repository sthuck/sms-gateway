# Backend (`@sms-gateway/backend`)

Fastify API, pg-boss worker, and MCP Streamable HTTP process.

## Layout (ports & adapters)

User-auth is packaged by layer (`domain` / `application` / `ports` /
`adapters` / `composition`). Pairing, device auth, and queue remain under
`src/device` and `src/queue` until PR B2. Details:
`docs/architecture-layers.md`.

```bash
pnpm lint:arch   # dependency-cruiser: domain/application stay framework-free; mcp must not import db-postgres
```

## MCP process (`pnpm mcp` / `src/mcp.ts`)

Separate Node process with **no database access**. Streamable HTTP at
`POST /mcp` (`@modelcontextprotocol/sdk`). Auth is the existing owner PAT
(`Authorization: Bearer smsg_pat_…`); MCP forwards the header to a cheap
PAT-allow-listed API probe (`GET /v1/streams?limit=1`) over
`API_INTERNAL_URL` and never validates the token itself. Tools:
`list_streams`, `get_stream_messages`, `search_stream` (see `docs/mcp.md`).

Required env (see `.env.example`):

| Variable              | Purpose                                                                      |
| --------------------- | ---------------------------------------------------------------------------- |
| `MCP_PUBLIC_URL`      | Public base URL of this MCP process                                          |
| `API_INTERNAL_URL`    | Cluster-internal API base URL for PAT probes / tools                         |
| `MCP_ALLOWED_ORIGINS` | Comma-separated browser Origins (DNS-rebinding). Missing `Origin` is allowed |
| `PORT`                | Listen port (default `8081`)                                                 |

Also: `HOST`, `LOG_LEVEL`, `TRUST_PROXY` (same grammar as the API). Set
`TRUST_PROXY` to the **exact** number of trusted hops (or an explicit proxy
IP/CIDR list) — never `true`. MCP uses it so `request.ip` is accurate before
setting `X-Forwarded-For` on upstream calls; the API must trust the MCP peer
the same way. The forwarded IP is used for **audit `ip` only**, not rate
limits. Also `MCP_UPSTREAM_TIMEOUT_MS`, `MCP_REQUEST_TIMEOUT_MS`,
`MCP_BODY_LIMIT_BYTES`. Do **not** set `DATABASE_URL` on the MCP Deployment.

## Database

- **Schema:** `src/adapters/db-postgres/schema.ts` (Drizzle ORM 0.45.x)
- **Migrations:** `drizzle/` — apply with `pnpm migrate:up`
- **Legacy CJS history:** `migrations-legacy/` (do not run for fresh DBs)
- **Never** `drizzle-kit push`

See `drizzle/README.md` and `docs/schema.md`.

```bash
export MIGRATE_DATABASE_URL=postgres://sms:sms@localhost:5432/sms
export SMS_APP_PASSWORD=sms_app
pnpm migrate:up
# existing legacy DB:
pnpm migrate:stamp
```
