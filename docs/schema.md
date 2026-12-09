# Postgres schema and RLS

Companion to Linear **STH-8**. The live source of truth is
`backend/src/adapters/db-postgres/schema.ts` plus the hand-reviewed Drizzle
baseline in `backend/drizzle/` (custom SQL for FORCE RLS, role, functions).
Legacy node-pg-migrate CJS files remain under `backend/migrations-legacy/`
as history only. This document explains the model, roles, and isolation
pattern.

Message bodies are stored as `body_ciphertext` (`bytea`). Columns hold
ciphertext only; per-user envelope encryption is STH-20 (see
`docs/encryption.md`). Wrapped DEKs live in `user_keys`. **Never log message
bodies, pairing codes, signatures, or key material.**

## ER diagram

```mermaid
erDiagram
  users ||--o{ user_identities : identities
  users ||--o{ sessions : sessions
  users ||--o{ devices : owns
  users ||--o{ pairing_codes : issues
  users ||--o{ messages : owns
  users ||--o{ streams : owns
  users ||--o{ stream_shares : owns
  users ||--o{ stream_shares : grantee
  users ||--o{ agent_clients : owns
  users ||--o{ audit_log : owns
  users ||--o{ sender_ai_optout : owns
  devices ||--|| device_credentials : has
  devices ||--o{ messages : uploads
  streams ||--o{ stream_membership : matches
  streams ||--o{ stream_shares : shared_as
  messages ||--o{ stream_membership : member_of
  agent_clients ||--o{ agent_grants : granted
  streams ||--o{ agent_grants : scoped_to

  users {
    uuid id PK
    uuid owner_id "equals id"
    text email
    bool mfa_enrolled
    text encryption_key_ref
    timestamptz created_at
  }

  user_identities {
    uuid id PK
    uuid owner_id FK
    text issuer
    text sub
  }

  sessions {
    uuid id PK
    uuid owner_id FK
    text session_id_hash
    text csrf_token_hash
    timestamptz expires_at
    timestamptz revoked_at
  }

  devices {
    uuid id PK
    uuid owner_id FK
    text name
    jsonb platform_info
    timestamptz last_seen_at
    device_status status
  }

  device_credentials {
    uuid id PK
    uuid owner_id FK
    uuid device_id FK
    text public_key "ES256 SPKI base64url"
    timestamptz revoked_at
  }

  pairing_codes {
    uuid id PK
    uuid owner_id FK
    text code_hash
    timestamptz expires_at
    timestamptz used_at
  }

  messages {
    uuid id PK
    uuid owner_id FK
    uuid device_id FK
    varchar device_msg_id
    varchar sender
    bytea body_ciphertext
    timestamptz received_at
    int sim_slot
    message_direction direction
  }

  streams {
    uuid id PK
    uuid owner_id FK
    text name
    stream_mode mode
    jsonb rules_json
    text ai_prompt
    int version
    stream_backfill_status backfill_status
    bigint last_membership_seq
  }

  stream_membership {
    uuid stream_id PK_FK
    uuid message_id PK_FK
    uuid owner_id FK
    matched_by matched_by
    real confidence
    int stream_version
    bigint membership_seq
  }

  stream_shares {
    uuid id PK
    uuid owner_id FK
    uuid stream_id FK
    text invitee_email
    uuid grantee_id FK
    share_status status
    timestamptz invited_at
    timestamptz expires_at
    timestamptz accepted_at
    timestamptz ended_at
    uuid ended_by
    timestamptz last_read_at
  }

  agent_clients {
    uuid id PK
    uuid owner_id FK
    text name
    agent_client_kind kind
    text key_hash
    text key_prefix
    text client_id
    text[] redirect_uris
  }

  agent_grants {
    uuid id PK
    uuid owner_id FK
    uuid agent_client_id FK
    uuid stream_id FK
    text[] scopes
  }

  audit_log {
    uuid id PK
    uuid owner_id FK
    audit_actor_type actor_type
    uuid actor_id
    text action
    uuid stream_id
    int message_count
    audit_target_type target_type
    uuid target_id
    inet ip
    text user_agent
    jsonb metadata
    timestamptz at
  }

  sender_ai_optout {
    uuid id PK
    uuid owner_id FK
    text sender_pattern
    text normalized_pattern
    timestamptz created_at
  }
```

## Tables

| Table | Notes |
| --- | --- |
| `users` | `owner_id` equals `id` (CHECK + BEFORE INSERT trigger). Not keyed by a single IdP subject. |
| `user_identities` | Maps `(issuer, sub)` → `users.id`, UNIQUE `(issuer, sub)`. Lets Authentik / generic OIDC stay switchable (STH-9). |
| `sessions` | Web UI server-side sessions (STH-9). Store only `session_id_hash` / `csrf_token_hash`; revoke on logout. |
| `devices` | `status`: `active` \| `revoked`. |
| `device_credentials` | One active credential row per device; ES256 SPKI public key per `docs/contracts/device-signing.md`. |
| `pairing_codes` | Short-lived, single-use. **Store only `code_hash`**, never the plaintext code. |
| `messages` | UNIQUE `(device_id, device_msg_id)` (idempotency). `device_msg_id` ≤ 128 chars. |
| `streams` | `mode`: `rules` \| `ai` \| `hybrid`. `last_membership_seq` is the high-water mark for commit-ordered membership sequence allocation (STH-80). |
| `stream_membership` | Composite PK `(stream_id, message_id)`; `owner_id` denormalised for RLS. `membership_seq` is a per-stream monotonic join sequence (unique with `stream_id`) used by resume/poll cursors (`order=sequence`). |
| `stream_shares` | Per-stream read-only sharing (Phase 7 / STH-68 / STH-83). Stored `status`: `pending` \| `active` \| `declined` \| `revoked`. API may show `expired` on read for past-due pending invites. Composite FK `(stream_id, owner_id) → streams(id, owner_id)`; partial unique `(stream_id, grantee_id)` for live shares. RLS on stream `owner_id`; grantee access via `SECURITY DEFINER` only. See `docs/design/stream-sharing.md`. |
| `agent_clients` | `api_key` (hash + prefix) or `oauth` (`client_id` + redirect URIs). |
| `agent_grants` | Scopes default `stream:read`. |
| `audit_log` | Actor is `owner_session` \| `pat` \| `device` \| `grantee` (STH-30). Optional `target_type` / `target_id` for one-click revoke (`owner_access_token`, `stream_share`, `device`). Append-only for `sms_app` (INSERT/SELECT only). Retention via `app.purge_audit_log` (SECURITY DEFINER; `EXECUTE` only for `sms_audit_retention`, 30-day floor in SQL). |
| `sender_ai_optout` | Per-owner sender patterns excluded from AI classification (STH-29). `sender_pattern` is owner-entered (optional trailing `*` for prefix); `normalized_pattern` is the match key (E.164 / lowercase). Unique `(owner_id, normalized_pattern)`. |
| `queue_processed_jobs` | Handler idempotency / dedupe keys (STH-12). Not for message bodies. |

Every owned table carries `owner_id` so RLS is a single predicate. Foreign
keys use `ON DELETE CASCADE` from `users` (and along device / stream /
client edges) so a hard delete of a user’s data is possible.
`audit_log.stream_id` is `ON DELETE SET NULL` so history can outlive a
stream row when desired.

Queue job storage lives in schema **`pgboss`** (not RLS). It is installed
by `scripts/bootstrap-pgboss.mjs` after migrations; see `docs/queue.md`.

## Roles

| Role | Purpose |
| --- | --- |
| **Migrator** (`sms` in local Compose / CI) | Owns tables and the `SECURITY DEFINER` lookups, runs Drizzle migrations via `scripts/migrate.mjs`. Connect with `MIGRATE_DATABASE_URL`. A superuser locally / in CI. In production, a non-superuser owner with **`CREATEROLE` and `BYPASSRLS`** (see below). |
| **`sms_app`** | Application / worker / MCP. `LOGIN`, **no** `BYPASSRLS`, **no** superuser. Connect with `DATABASE_URL`. |
| **`sms_audit_retention`** | `NOLOGIN` retention role (STH-113). Sole grantee of `EXECUTE` on `app.purge_audit_log`. `sms_app` is a member with `INHERIT FALSE` and must `SET LOCAL ROLE` for the worker purge. |

### `sms_app` password

- `SMS_APP_PASSWORD` is **required** for `migrate:up` (no hardcoded default in
  `scripts/migrate.mjs`). Missing → fail fast.
- On first create only, migrate sets the role password via a parameterized
  `ALTER ROLE` (never interpolated into migration SQL logs).
- Later `migrate:up` runs **do not** reset the password.
- To rotate: run manually as the migrator role —

```sql
ALTER ROLE sms_app PASSWORD '<new-secret>';
```

Secrets: put `DATABASE_URL`, `MIGRATE_DATABASE_URL`, and `SMS_APP_PASSWORD`
in the environment or a secret store — never commit them. Compose / CI /
`.env.example` use the labelled **local-dev-only** value `sms_app`.

```bash
# Migrate (privileged) — SMS_APP_PASSWORD required
MIGRATE_DATABASE_URL=postgres://sms:sms@localhost:5432/sms \
SMS_APP_PASSWORD=sms_app \
  pnpm --filter @sms-gateway/backend migrate:up

# Existing local DB that already ran legacy CJS migrations:
pnpm --filter @sms-gateway/backend migrate:stamp

# App (RLS-enforced)
DATABASE_URL=postgres://sms_app:sms_app@localhost:5432/sms
```

### Migrator notes

- **Fresh DB:** `migrate:up` applies the Drizzle baseline only (do not also run
  `migrations-legacy/*.cjs`).
- **Existing DB:** if `pgmigrations` shows the legacy head and the Drizzle
  journal is empty, `migrate:stamp` records the baseline as applied **without**
  re-running DDL. `created_at` uses the journal entry's exact `when` (not
  wall-clock — see drizzle-orm#5769). Before stamping, the wrapper asserts every
  in-scope object is owned by the migrator role (`current_user` on
  `MIGRATE_DATABASE_URL`), then compares the live catalog to
  `drizzle/expected-catalog.json` (policies, ENABLE+FORCE RLS, grants / default
  privileges, `sms_app` role attributes, function `search_path`) and refuses with
  a listed diff on mismatch. Stamp is idempotent when the baseline row is already
  present.
- **Legacy `public` CREATE:** Postgres ≤14 (and some restored dumps) grant
  `CREATE` on schema `public` to `PUBLIC`. Stamp refuses that ACL. Remedy:

```sql
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
```
- **Legacy mistaken `up`:** if `public.pgmigrations` exists and the Drizzle
  journal is empty, `migrate:up` fails with `legacy DB detected: run migrate:stamp`
  instead of a raw `CREATE SCHEMA app failed`.
- **Down:** Drizzle has no down migrations. There is no `migrate:down` script —
  restore a backup or recreate the database.
- **Never** `drizzle-kit push` (no push script; CI greps for it). Apply only via
  `pnpm migrate:up` / `migrate:stamp`. Authors use `drizzle-kit generate`; CI
  runs `pnpm drizzle:check` so generate is a no-op against the committed snapshot
  and journal `when` values strictly increase.
- **Concurrency:** `migrate:up` / `stamp` take a Postgres advisory lock so
  concurrent runs serialize.
- CI `pnpm schema:equivalence` asserts legacy+stamp ≡ drizzle baseline via:
  1. normalized `pg_dump --schema-only --no-privileges` (ignoring
     `pgmigrations`, `drizzle.__drizzle_migrations`, and `pgboss`), **and**
  2. a catalog fingerprint diff covering table/function/schema/database ACLs
     (`aclexplode`), `pg_default_acl`, `sms_app` role flags (`rolcanlogin`,
     `rolbypassrls`, `rolsuper`, …), function `proconfig` (`search_path`),
     `relrowsecurity` / `relforcerowsecurity`, `pg_policies`, and homogeneous
     migrator ownership of tables / functions / types / schemas / database.

## RLS

- `ENABLE ROW LEVEL SECURITY` **and** `FORCE ROW LEVEL SECURITY` on every
  owned table.
- Policy `owner_isolation` for role `sms_app`:
  `USING (owner_id = app.current_owner_id())`
  `WITH CHECK (owner_id = app.current_owner_id())`.
- `app.current_owner_id()` reads `current_setting('app.owner_id', true)`.
  Missing, empty, or invalid values yield `NULL` → **zero rows**, never an
  error that could leak existence and never a bypass.

### Request-scoped helper

`withOwner(pool, ownerId, fn)` (see `backend/src/db/with-owner.ts`) opens a
transaction, runs `SELECT set_config('app.owner_id', $1, true)` (third
argument `true` = transaction-local), then invokes `fn`. No global session
state leaks between pooled requests.

## Device and pairing lookups (pre-owner)

Device ingestion and pairing authenticate by device id or pairing code
**before** `app.owner_id` is known. The app role must not use `BYPASSRLS`.

Narrow `SECURITY DEFINER` functions (owned by the migrator, `search_path`
pinned, `EXECUTE` granted only to `sms_app`).

**Their owner must bypass RLS** (superuser or `BYPASSRLS`). Every table uses
`FORCE ROW LEVEL SECURITY`, which applies to the table owner too, and these
functions run as that owner with no `app.owner_id` set. With a plain
non-superuser owner they silently return **no rows**. Symptoms: OIDC login
succeeds, but `/v1/auth/me` returns 401 (session not found), and the next login
fails with a duplicate key on `user_identities` (identity not found). Local
Compose and CI use a superuser migrator, so tests do not catch this.

| Function | Use |
| --- | --- |
| `app.lookup_device_for_auth(device_id)` | Returns `owner_id`, status, public key for signature verify. |
| `app.lookup_pairing_code(code_hash)` | Returns `owner_id` for a non-expired, unused code. |
| `app.lookup_user_identity(issuer, sub)` | Returns `owner_id` for an OIDC identity (STH-9). |
| `app.lookup_session(session_id_hash)` | Returns session owner / CSRF hash / expiry (STH-9). |
| `app.lookup_user_by_email(email)` | Optional email auto-link only (`AUTO_LINK_BY_EMAIL`). |

Shared (non-RLS) support tables in schema `app` for multi-instance device auth
(STH-14): `app.device_replay_cache` (nonce/signature TTL 360 s) and
`app.rate_limit_buckets` (pair IP / global invalid counters). See
`docs/pairing.md`.

Pattern:

1. Call the lookup function (no `app.owner_id` yet).
2. Verify signature / code as appropriate in application code.
3. Enter `withOwner(ownerId, …)` for all subsequent reads/writes
   (insert device, burn pairing code, upsert messages).

Do not broaden these functions to return message bodies or arbitrary
rows.

## Stream sharing functions (Phase 7)

Grantee-side share access does **not** add a second RLS policy. It uses the
same migrator-owned `SECURITY DEFINER` pattern (pinned `search_path`,
`EXECUTE` only to `sms_app`). The `viewer` argument is always the
authenticated user id from session, JWT, or PAT — never client input.
See `docs/design/stream-sharing.md` and `docs/adr/0004-stream-sharing.md`.

| Function | Use |
| --- | --- |
| `app.share_list_incoming(viewer)` | Pending (including past-expiry) and active shares for the viewer; joins streams with `s.owner_id = ss.owner_id`. App maps past-due pending → `expired` on read. |
| `app.shared_stream_list(viewer)` | Viewer's `active` shares as stream-list entries (id, name, mode, version, backfill_status, timestamps, owner display name/email); joins streams with `s.owner_id = ss.owner_id`. Omits `rules_json` / `ai_prompt`. List-streams callers may add `LIMIT`. |
| `app.share_respond(viewer, share_id, accept)` | Accept or decline a pending, non-expired invite claimed by the viewer. Accept refuses cleanly when another live share already exists for `(stream_id, grantee)`. |
| `app.share_leave(viewer, share_id)` | Grantee leaves an `active` share. |
| `app.claim_pending_shares(viewer, account_email)` | At login, bind pending invites whose `invitee_email` matches `lower(account_email)`. Skips invites that would collide with an existing live share for the viewer. No `email_verified` check in v1. |
| `app.shared_stream_page(viewer, stream_id, limit, order, cursor_t, cursor_id, after_seq, ip)` | Sole cross-tenant message read. Requires an `active` share pinned to the stream owner; clamps `limit` to 1..201 (contract max 200 + hasMore probe); `RAISE`s on unknown `order`. Returns ciphertext + decrypt context (`owner_id`, `device_id`, `device_msg_id`) plus `membership_seq`. Writes `share.read` audit and bumps `last_read_at` in the same transaction. |

## Membership sequence allocation (STH-80)

`stream_membership.membership_seq` is **not** a `BIGSERIAL`. Sequence
`nextval` is assigned at INSERT time, not commit time: two concurrent
writers can allocate 11 and 12, and if 12 commits first a resume reader
that already advanced past 12 will never see 11.

Instead each `streams` row holds `last_membership_seq`. Writers allocate
inside the same transaction that inserts membership rows:

```sql
UPDATE streams
SET last_membership_seq = last_membership_seq + $n
WHERE id = $1
RETURNING last_membership_seq;
```

The `UPDATE` takes a row lock that serializes writers per stream until
commit, so a sequence value becomes visible to readers only after the
allocating transaction commits. Re-adding a message that was previously
removed from the stream allocates a **new** sequence (delete then insert).

Browse listing (`order=received_at`) still uses `messages.received_at`;
agent/MCP resume uses `order=sequence` on `membership_seq ASC`.

## Empty `rules_json` backfill (STH-104)

`streams` has no inactive/paused column. Historical `mode` `rules` /
`hybrid` rows with `rules_json = '[]'::jsonb` are not deleted and their
existing `stream_membership` rows are left in place.

After STH-104 the rule evaluator treats `[]` (and empty `and`/`or` groups)
as matching nothing, so those streams stop collecting new messages without a
data migration. Operators who want a clean definition should PATCH a
non-empty rule set (or delete the stream) via the owner API. Mode `ai`
streams may keep `[]`.

## Limits

Every clamp and cap the backend enforces. Keep this table, the OpenAPI contract and the code in step (see the self-check in `AGENTS.md`). Rate-limit values marked env are the defaults and can be overridden.

### Page sizes

| Limit                                   | Default / max                                                                                     | Enforced in                                                                                                                             |
| --------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/streams` `limit`               | 50 / 200. Applies to the **merged** own+shared list (own first, then shared); each SQL query is also capped at `limit`. | `backend/src/application/use-cases/list-streams.ts` (400 outside 1..200)                                                                |
| `GET /v1/streams/{id}/messages` `limit` | 50 / 200                                                                                          | `backend/src/application/use-cases/list-stream-messages.ts` (400 outside 1..200; requests `limit + 1` rows for the `next_cursor` probe) |
| Shared stream page SQL clamp            | 1..201 rows (200 + 1 probe)                                                                       | `app.shared_stream_page` in `backend/drizzle/0011_shared_stream_page_limit.sql` (0006 clamped to 101)                                   |
| `GET /v1/messages` `limit`              | 50 / 200                                                                                          | `backend/src/application/use-cases/list-messages.ts`                                                                                    |
| `GET /v1/messages` `q` search           | scan at most 500 ciphertext rows, 2 s budget, `q` up to 200 chars                                 | `backend/src/application/body-search.ts` (shared with stream search)                                                                   |
| `GET /v1/streams/{id}/messages` `q`     | same scan/budget/`q` length as inbox search; owner only; shared → `search_not_supported_for_shared_stream` | `list-stream-messages.ts` + `body-search.ts` (STH-91)                                                                            |
| `GET /v1/devices` `limit`               | 50 / 200                                                                                          | `backend/src/application/use-cases/list-devices.ts`                                                                                     |
| `POST /v1/streams:preview` `limit`      | 500 / 500                                                                                         | `backend/src/application/use-cases/preview-stream.ts`                                                                                   |

### Sharing caps and rate limits

| Limit                                                 | Value        | Enforced in                                                                                                                                      |
| ----------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Live shares per stream (non-expired pending + active) | 10           | `MAX_SHARES_PER_STREAM` in `backend/src/domain/share/invite.ts`; counted in `backend/src/adapters/db-postgres/share-repository.ts`               |
| Pending invites per owner (non-expired)               | 25           | `MAX_PENDING_SHARES_PER_OWNER`, same files                                                                                                       |
| Invite attempts per owner                             | 20 / hour    | `SHARE_INVITES_PER_HOUR` in `invite.ts`; `backend/src/adapters/db-postgres/pg-share-invite-rate-limiter.ts` (`app.rate_limit_buckets`; locks the bucket row once it exists) |
| Shared-stream page reads per viewer                   | 120 / minute | `SHARE_READS_PER_MINUTE` in `invite.ts`; `pg-share-read-rate-limiter.ts` (`app.rate_limit_buckets`, row lock)                                    |
| Invite lifetime                                       | 14 days      | `SHARE_INVITE_TTL_MS` in `invite.ts`                                                                                                             |
| Invitee email length                                  | 3..320 chars | `normalizeInviteEmail` in `invite.ts`                                                                                                            |

The per-stream and pending-per-owner caps are a `COUNT` followed by an `INSERT` in one `withOwner` transaction. Before counting, `PgShareRepository.insert` takes a transaction-scoped advisory lock keyed on `owner_id` (`pg_advisory_xact_lock(hashtextextended('invite-caps:' || owner_id::text, 0))`), so concurrent invites for the same owner cannot overshoot either cap (STH-107). On a successful create, `share.invite` is written to `audit_log` in that same transaction (STH-102). The unique indexes still only cover `(stream_id, invitee_email)` and `(stream_id, grantee_id)`. Cap / hourly denials use distinct problem codes: `share_limit_per_stream`, `share_limit_pending_owner`, `invite_rate_limited` (HTTP 429). The hourly invite and read rate limits go through `consumeRateLimit`, whose `SELECT … FOR UPDATE` on `app.rate_limit_buckets` locks nothing while the bucket row does not exist yet, so two first hits in a window can both pass (open row in `REVIEW.md`, 2026-12-09, `rate-limit.ts`). They are also fixed windows from `window_start`, not rolling hours.

### Stream definitions

| Limit                              | Value              | Enforced in                                               |
| ---------------------------------- | ------------------ | --------------------------------------------------------- |
| Rule nesting depth / total nodes   | 8 / 64             | `backend/src/domain/stream/types.ts`, `validate-rules.ts` |
| Regex pattern / haystack length    | 256 / 32 768 chars | `types.ts`; `backend/src/adapters/re2/re2-compiler.ts`    |
| Keywords per rule / keyword length | 32 / 64 chars      | `types.ts`                                                |
| Sender value length                | 64 chars           | `types.ts`                                                |
| Stream name / AI prompt length     | 120 / 4 000 chars  | `types.ts`                                                |

### AI classifier opt-outs (STH-29)

| Limit | Value | Enforced in |
| --- | --- | --- |
| Opt-outs per owner | 100 | `MAX_AI_OPTOUTS_PER_OWNER` in `backend/src/domain/ai/optout-pattern.ts`; counted in `backend/src/adapters/db-postgres/sender-ai-optout-repository.ts` |
| Pattern length (incl. trailing `*`) | 1..65 | `MAX_AI_OPTOUT_PATTERN_LEN` / `parseAiOptoutPattern`; OpenAPI `maxLength: 65` |

Per-owner cap is a `COUNT` followed by an `INSERT` in one `withOwner` transaction. Before counting, `PgSenderAiOptoutRepository.insert` takes `pg_advisory_xact_lock(hashtextextended('sender-ai-optout:' || owner_id::text, 0))`. Unique `(owner_id, normalized_pattern)` rejects duplicates as `409 conflict`. Cap denial uses `400 ai_optout_limit` (plain validation, not a rate limit). Create/delete write `ai_optout.create` / `ai_optout.delete` audit rows in the same transaction.

HTTP: `/v1/ai-optouts` is **session cookie or OIDC JWT only** (including GET). Owner PATs get `403` on every method — not on `OWNER_PAT_READ_ALLOWLIST`. Default phone region for pattern/sender normalisation is `IL` (STH-111).

### Devices, ingestion and tokens

| Limit                                          | Value                                              | Enforced in                                                                              |
| ---------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Messages per batch                             | 100                                                | `MAX_BATCH_MESSAGES` in `backend/src/domain/message/types.ts`; `ingest-message-batch.ts` |
| Request body                                   | 1 048 576 bytes (1 MiB)                            | `MAX_BODY_BYTES` in `backend/src/adapters/device-crypto/signing.ts`; `raw-body.ts`       |
| Message `body` / `device_msg_id`               | 32 768 chars / 128 chars                           | `backend/src/domain/message/types.ts`                                                    |
| Ingest requests per device (env)               | 60 / minute                                        | `INGEST_RATE_LIMIT_PER_DEVICE`, `backend/src/adapters/ingest/config.ts`                  |
| Ingested messages per device (env)             | 10 000 / hour                                      | `INGEST_MESSAGE_RATE_LIMIT`, `config.ts`                                                 |
| Pairing attempts per IP (env)                  | 10 / 60 s                                          | `PAIR_RATE_LIMIT_PER_IP`, `backend/src/adapters/db-postgres/rate-limit.ts`               |
| Invalid pairing codes, global (env)            | 120 / 60 s                                         | `PAIR_GLOBAL_INVALID_LIMIT`                                                              |
| Invalid pairing codes per IP before lock (env) | 20, then locked 900 s                              | `PAIR_IP_INVALID_LOCK_THRESHOLD`, `PAIR_IP_INVALID_LOCK_SEC`                             |
| Device signature clock skew / replay window    | 300 s / 360 s                                      | `backend/src/adapters/device-crypto/signing.ts`                                          |
| Pairing code lifetime                          | 5 minutes                                          | `PAIRING_CODE_TTL_SECONDS` in `backend/src/domain/device/pairing.ts`                     |
| Access header pass-through                     | 8 headers, 2 048 JSON bytes, name 128, value 1 024 | `backend/src/domain/access-headers.ts`                                                   |
| PAT name / expiry                              | 120 chars / 1..366 days                            | `backend/src/domain/auth/access-token.ts`                                                |
| Device name                                    | 120 chars                                          | `backend/src/application/use-cases/rename-device.ts`                                     |

### MCP (process limits)

| Limit | Value | Enforced in |
| --- | --- | --- |
| Per-token MCP requests after successful PAT probe (env) | 120 / 60 s | `MCP_RATE_LIMIT_PER_TOKEN`, `MCP_RATE_LIMIT_WINDOW_SEC`; bucket `mcp:pat:` + sha256(token) created only after the probe succeeds (`adapters/mcp/rate-limit.ts`, STH-108) |
| Pre-auth / failed-probe attempts per client IP (env) | 60 / 60 s | `MCP_RATE_LIMIT_PER_IP`, `MCP_RATE_LIMIT_IP_WINDOW_SEC`; bucket `mcp:ip:` + `request.ip` |
| Rate-limit map hard cap (env) | 4 096 buckets / limiter (LRU + lazy expiry sweep) | `MCP_RATE_LIMIT_MAX_BUCKETS` |
| MCP request body | 1 048 576 bytes (1 MiB) | `MCP_BODY_LIMIT_BYTES` |
| MCP upstream / request timeouts | 5 s / 30 s | `MCP_UPSTREAM_TIMEOUT_MS`, `MCP_REQUEST_TIMEOUT_MS` |

MCP has **no** `DATABASE_URL` and does not write `app.rate_limit_buckets`. Helm fails the render when `mcp.replicaCount > 1` because these limiters are in-memory and do not share counters across replicas.

## Indexes (selected)

- `messages (owner_id, received_at DESC)`
- `messages (device_id, device_msg_id)` unique
- `stream_membership (stream_id, created_at DESC)`
- `stream_membership (stream_id, membership_seq)` unique (`stream_membership_stream_seq_unique`; backs `order=sequence` seeks)
- `user_identities (issuer, sub)` unique
- `pairing_codes (code_hash)` unique
- `audit_log (owner_id, at DESC)` — legacy browse index
- `audit_log (owner_id, at DESC, id DESC)` — keyset pagination + filters (STH-30)

### Audit log privileges & retention (STH-30)

- **Actors:** `owner_session` (browser/JWT), `pat` (owner PAT including MCP
  tool calls that forward a PAT), `device` (pairing), `grantee` (share
  accept/decline/leave/read). AI/OAuth/agent principals are out of scope.
- **Append-only:** `sms_app` has `SELECT` + `INSERT` only.
  `UPDATE` / `DELETE` / `TRUNCATE` are revoked. RLS `FORCE` still applies.
- **Retention:** `AUDIT_RETENTION_DAYS` (default 365). App config clamps to a
  minimum floor of **30** days, and `app.purge_audit_log` **also rejects** any
  cutoff newer than `now() - 30 days` (STH-113). The worker schedules
  `audit.retention` daily, `SET LOCAL ROLE sms_audit_retention`, then calls
  `app.purge_audit_log(cutoff, batch)` (SECURITY DEFINER; `EXECUTE` only for
  `sms_audit_retention`, not `sms_app`). Direct `DELETE` by `sms_app` remains
  denied.
- **Read API:** `GET /v1/audit` and `GET /v1/audit/export` are session/JWT
  only (PATs → 403). Filters include `stream_id`. Export capped at 50 000 rows
  with `X-Audit-Export-Truncated` / `X-Audit-Export-Max-Rows` headers.
  List/export null `ip` / `user_agent` for `actor_type: grantee` rows.

## Encryption at rest

`messages.body_ciphertext` stores opaque AES-GCM envelope bytes (STH-20).
Per-user wrapped DEKs are in `user_keys` (`FORCE RLS`). Cleartext and key
material must not appear in logs, traces, queue payloads, or error reports.
See `docs/encryption.md`.
