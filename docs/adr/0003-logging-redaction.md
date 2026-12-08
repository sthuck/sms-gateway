# ADR 0003: Structured logging and secret redaction

## Status

Accepted (STH-63 / STH-6)

## Context

The SMS Gateway handles OTPs, bank alerts, session cookies, OIDC tokens,
owner PATs, device signatures, pairing codes, and per-user encryption keys.
A single accidental log of a request body, `Authorization` header, or OIDC
callback query string would leak high-value secrets into whatever drains
stdout (containers, log aggregators, support exports).

Fastify uses pino. Default request serializers include headers; URLs include
query strings; error objects sometimes carry custom properties (bodies, SQL
params). We need a single, explicit policy so every process (API, worker, MCP)
redacts the same fields and never dumps full request/response payloads.

## Decision

### Never log

Treat the following as **never-logged** (values replaced with `[REDACTED]`,
or omitted by serializers):

| Class | Examples |
| --- | --- |
| SMS content | `body`, `text`, `message` / `messages[*].body`, plaintext and ciphertext |
| Auth credentials | `Authorization` / Bearer PATs & JWTs, session / CSRF cookies, `Set-Cookie` |
| OIDC | client secret; callback `code`, `state`, `id_token`, `access_token`, `refresh_token` |
| Pairing | pairing codes, `qr_payload`, device signatures / nonces / public keys at rest in logs |
| Encryption | `KEK` / `KEK_FILE`, DEKs, `wrapped_dek`, `body_ciphertext` |
| Tokens | PAT plaintext (`token` / `secret` at creation), API keys |
| Infra secrets | `DATABASE_URL`, DB passwords, Cloudflare Access client secrets / `access_headers` |
| Queue payloads | arbitrary `job.data` dumps — log IDs only (`owner_id`, event `type`, …) |

### Mechanism

1. **`buildLoggerOptions` / `createLogger`** (`backend/src/logger.ts`) — shared by
   API (`buildApp`), worker, and MCP.
2. **pino `redact.paths`** — path list (`REDACT_PATHS`) covers top-level and
   common nested shapes (`req.body…`, `headers…`, `err…`, CF Access, etc.).
3. **Serializers**
   - `req`: method, **sanitized** URL, host, remoteAddress only (no headers/body).
   - `res`: `statusCode` only.
   - `err`: `type` / `message` / `stack` / `code` / `statusCode` only — strips
     custom props that may embed bodies or params.
4. **`sanitizeUrl`** — redacts sensitive query keys in logged URLs (OIDC
   callback is the primary case). Also applied when binding `request.log` child
   context in `buildApp`.
5. **Handler discipline** — prefer logging IDs and error messages; never attach
   `request.body`, raw headers, or PAT/pairing secrets to log fields. Queue DLQ
   observers must not dump `job.data`.

### Extending the policy

When adding a new secret-bearing field or route:

1. Add the pino path(s) to `REDACT_PATHS` (and query keys to
   `SENSITIVE_QUERY_KEYS` when they appear in URLs).
2. Prefer omitting the field in application log calls over relying on redaction.
3. Extend `backend/test/logger.test.ts` and, for HTTP surfaces,
   `backend/test/logger-routes.test.ts` so a captured pino destination asserts
   the literal secret never appears.

## Consequences

- Request access logs remain useful (method, path, status, request id) without
  headers or bodies.
- OIDC callback lines show `[REDACTED]` query values instead of auth codes.
- Over-broad keys such as `code` / `state` / `token` redact non-secret uses of
  those names in log objects; that is an intentional safety bias.
- Redaction is not a substitute for keeping secrets out of error **messages**;
  throw/log text must still avoid embedding SMS bodies or credentials.
