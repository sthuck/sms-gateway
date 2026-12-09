# Stream sharing (Phase 7) — design

> **Status: Approved by Aviad (9 Dec 2026). All questions are decided: four by Aviad's review answers, the rest by keeping the recommended defaults ("Approved by Aviad 9 Dec, default kept"). Phase 7 work may start.**
> Linear: [Stream sharing (Phase 7) design](https://linear.app/sthuck/document/stream-sharing-phase-7-design-5cc1313f9cf9) · milestone **Phase 7: Stream sharing** (project SMS Gateway).

## 0. Decisions from Aviad's review (9 Dec)

| \#  | Question                      | Decision                                                                                                                                                                                                                                                                                                              |
| --- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | OTP masking                   | **Not needed. Decided by Aviad 9 Dec.** OTPs are a big part of why this project exists (example: a kid managing a parent's phone). All masking is removed from the design. Ticket [STH-72](https://linear.app/sthuck/issue/STH-72/code-masking-module-for-shared-messages-otp2fa-codes) (masking module) is canceled. |
| 2   | Email trust                   | **Verified-email claiming is not needed in v1. Decided by Aviad 9 Dec.** Simplest claim flow: any signed-in user whose account email matches the invite can see and accept it. Verified-email claiming is deferred.                                                                                                   |
| 3   | History                       | **The grantee sees exactly what the stream shows, including history. Decided (simplest option, per Aviad's request to pick the simpler design).** No accept-time cutoff and no opt-in flag.                                                                                                                           |
| 4   | Recipient's agents, PATs, MCP | **Must be able to read shared streams in v1. Decided by Aviad 9 Dec.** Shared streams appear in the normal stream list and read endpoints, marked `shared` with the owner shown (decision below, section 6).                                                                                                          |

## 1. Goal

A user (the **owner**) can share one of their streams with another user (the
**grantee**). The grantee can read the messages that match that stream, nothing
else, including through their own agents, PATs and MCP clients. The owner can
see who has access and can revoke it at any time.

Non-goals for v1: sharing the whole inbox, team or org inboxes, editing a
shared stream, sharing devices, forwarding or re-sharing by the grantee,
notifications to the grantee, and sending invite emails.

## 2. How things work today (what we build on)

- **Stream** = a saved filter owned by one user: `streams` row
  (`owner_id`, `name`, `mode` rules|ai|hybrid, `rules_json`, `ai_prompt`,
  `version`, `backfill_status`). Streams do not copy messages. The worker
  writes `stream_membership(stream_id, message_id, owner_id, matched_by, confidence, stream_version)`; messages stay in the owner's inbox.
- **Read path today:** `GET /v1/streams/{id}/messages` joins
  `stream_membership` to `messages` under `withOwner(ownerId)`, then decrypts
  each body with the owner's DEK (AES-GCM, AAD = owner/device/device_msg_id).
- **Tenant isolation:** every owned table has `owner_id` and
  `FORCE ROW LEVEL SECURITY` with one policy,
  `owner_id = app.current_owner_id()`. `withOwner` sets the GUC
  transaction-locally. Pre-owner lookups (device auth, pairing, login) use
  narrow `SECURITY DEFINER` functions. CI asserts that with owner A set, no
  table returns owner B rows.
- **Auth:** session cookie or OIDC JWT for owners; owner PATs are read-only and
  default-deny. The PAT allow-list today is `GET /v1/messages`,
  `GET /v1/messages/:id`, `GET /v1/devices`. Stream routes are session/JWT
  only today (`requireOwnerWriteAuth`), so PATs cannot read streams yet.
- **Agents:** `agent_clients` / `agent_grants` tables exist but the code is
  still backlog (STH-26/27); the MCP server is a stub ([STH-34](https://linear.app/sthuck/issue/STH-34/mcp-server-list-streams-get-stream-messages-search-stream)).
- **Cursors:** browse order is the message's `received_at`. Resume/poll uses
  `order=sequence` on commit-ordered `stream_membership.membership_seq`
  ([STH-80](https://linear.app/sthuck/issue/STH-80/stream-resume-cursor-order-by-membership-sequence-not-message-received)), so a client polling for new messages does not miss
  late-uploaded or reclassified ones.
- **Audit:** `audit_log` (owner-scoped; actor `user|device|agent`). Only token
  create/revoke write to it today; the audit UI is [STH-30](https://linear.app/sthuck/issue/STH-30/audit-log-write-path-ui-and-one-click-revoke).
- **No mail infrastructure** and no usernames: users are identified by OIDC
  identity and `users.email`.

## 3. Sharing semantics

| Topic                            | v1 design                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit shared                      | One stream, to one grantee per share. A stream can have several shares (cap 10 pending + active).                                                                                                                                                                                                                                              |
| Role                             | Read-only viewer. No role column yet (add an enum when an editor role is real).                                                                                                                                                                                                                                                                |
| What the grantee sees            | Stream name, owner's display name or email, and per message: `id`, `sender`, `body`, `received_at`, `direction` (bodies unredacted, including OTP codes). **Hidden:** rules, AI prompt, device, SIM slot, match confidence, the owner's other streams.                                                                                         |
| History                          | **Decided: the grantee sees exactly what the stream shows, including history.** No accept-time cutoff and no per-share history flag. When the owner edits the rules and the stream is reclassified, the grantee's view changes with it, the same as the owner's.                                                                               |
| New messages                     | Appear for the grantee as soon as the worker adds them to the stream (live membership).                                                                                                                                                                                                                                                        |
| Stream edited                    | Rule changes reclassify the stream, so the grantee's view changes with it. The owner UI warns when a stream has active shares.                                                                                                                                                                                                                 |
| Revocation                       | Owner revokes (or grantee leaves). Takes effect on the next request, for the grantee's session and for their PATs, agents and MCP clients: same `404` as a stream that does not exist. The row is kept (status `revoked`) for audit. Nothing is copied, so there is nothing to claw back, but the grantee or their agent may have copied text. |
| Re-share                         | A new invite creates a new row and needs a fresh accept. A declined or revoked share can be re-invited.                                                                                                                                                                                                                                        |
| Transitive                       | None. The grantee cannot re-share, cannot see who else has access.                                                                                                                                                                                                                                                                             |
| Stream deleted / account deleted | `ON DELETE CASCADE` from `streams` and `users` (both owner and grantee side). Covered by `DeleteUserData` tests.                                                                                                                                                                                                                               |

## 4. Invite flow

1. Owner enters the grantee's **email** (no usernames exist) on the stream's
   Share dialog: `POST /v1/streams/{id}/shares`.
2. The server lowercases the email and stores a `pending` share with
   `expires_at = now + 14 days`. If an account with that email exists, the
   server fills `grantee_id` (internal; never exposed to the owner).
3. **The response is identical whether or not an account exists** (201 +
   share with status `pending`). This avoids an account-enumeration oracle.
4. **Grantee has an account:** the invite shows up under "Shared with me"
   (badge in the nav). Accept or decline. Accept sets `active` and
   `accepted_at`.
5. **Grantee has no account yet:** the share stays `pending` with
   `grantee_id` NULL. On login, `CompleteLogin` calls
   `app.claim_pending_shares(viewer, account_email)` to bind pending invites
   whose `invitee_email` equals the account email (case-insensitive).
   **Decided by Aviad 9 Dec:** no `email_verified` requirement in v1. Claimed
   invites are still only `pending`; access starts only when the grantee
   accepts. Verified-email claiming is **deferred** (open for later if the
   IdP can be made to assert `email_verified`).
6. **No email is sent in v1** (no mail infra). The Share dialog tells the owner
   to send the person the app URL. A later ticket can add email via SMTP.
7. Expired invites are treated as expired at read time (no sweeper needed).
   Self-invite is rejected.

## 5. Data model and migrations

One additive Drizzle migration (next free tag after `0004_melodic_salo` /
STH-80 — do **not** reuse `0004`), generated with `drizzle-kit generate`
plus hand-reviewed custom SQL like the baseline. No down migration
(consistent with the project); the change is additive, so rolling the app
back leaves an unused table.

```
stream_shares
  id               uuid pk default gen_random_uuid()
  owner_id         uuid not null  -> users(id) ON DELETE CASCADE   -- stream owner; RLS column
  stream_id        uuid not null  -> streams(id) ON DELETE CASCADE
  invitee_email    text not null                                    -- lowercased
  grantee_id       uuid null      -> users(id) ON DELETE CASCADE
  status           share_status not null default 'pending'          -- pending|active|declined|revoked
  invited_at       timestamptz not null default now()
  expires_at       timestamptz not null default now() + interval '14 days'
  accepted_at      timestamptz null
  ended_at         timestamptz null                                 -- declined or revoked
  ended_by         uuid null                                        -- owner or grantee user id
  last_read_at     timestamptz null
  CHECK (status <> 'active' OR grantee_id IS NOT NULL)
  UNIQUE (stream_id, invitee_email) WHERE status IN ('pending','active')
  INDEX (owner_id, stream_id)
  INDEX (grantee_id, status) WHERE grantee_id IS NOT NULL
```

There are no `include_history`, `visible_from` or masking columns.

- `owner_id` makes it a normal owned table: `ENABLE` + `FORCE RLS`, the single
  `owner_isolation` policy, added to `owned-tables.json`, `schema.md`, and
  `expected-catalog.json` (`pnpm catalog:write`).
- **No second RLS policy.** The "no other owner's rows" invariant that CI
  asserts stays literally true. Grantee-side access goes through
  `SECURITY DEFINER` functions, the same pattern as the device and login
  lookups (migrator-owned, BYPASSRLS owner, pinned `search_path`, `EXECUTE`
  only to `sms_app`):
  - `app.share_list_incoming(viewer)` — invites and active shares for the
    viewer, with only: share id, stream id, stream name, inviter display
    name/email, status, dates.
  - `app.shared_stream_list(viewer)` — the viewer's `active` shares as stream
    list entries (stream id, name, owner display name/email), for merging into
    the normal stream list.
  - `app.share_respond(viewer, share_id, accept)` and
    `app.share_leave(viewer, share_id)` — state transitions with the guards
    (viewer matches, status `pending` and not expired, or `active`).
  - `app.claim_pending_shares(viewer, account_email)` — binds pending invites
    by email at login.
  - `app.shared_stream_page(viewer, stream_id, limit, cursor, ip)` — the only
    cross-tenant read of messages. Requires an `active` share for that viewer
    on that stream, joins `stream_membership` to `messages`, returns
    `id, sender, body_ciphertext, received_at, direction, device_id,
device_msg_id, owner_id, membership_seq` (and must accept the same
    `order` / resume cursor semantics as the owner path once STH-80 is live),
    and writes the audit row and bumps `last_read_at` in the same transaction
    (no read without an audit row). The `viewer` argument is always the
    authenticated user id resolved from the session, JWT or PAT, never client
    input.
- **Encryption:** bodies are encrypted with the **owner's** DEK, and the AAD is
  `owner_id + device_id + device_msg_id`. So the app decrypts with the owner's
  key context, not the viewer's. The wrapped DEK lives in `user_keys`, which is
  RLS-protected by the owner's id, and the key repository loads it with
  `withOwner(ownerId)`. The read path therefore does two steps in sequence:
  (1) fetch the page through `app.shared_stream_page` as the viewer, then
  (2) decrypt each row with the owner's id from that row, which the function
  returns only for messages that passed the share check. It does not run
  inside the viewer's `withOwner` transaction. No new key material and no
  re-encryption of messages.
- _Alternative considered:_ additive RLS policies on `streams`,
  `stream_membership`, `messages` keyed on a viewer GUC. It enforces the rule
  in every query but widens three core policies and breaks the single-predicate
  invariant. Rejected for v1; revisit if shared reads multiply.

## 6. API, PAT, agent and MCP access

**Decision: shared streams are included in the normal stream endpoints** (as
Aviad preferred), rather than a separate shared-streams API.

Why this stays simple:

- **RLS:** the own-stream half of each query runs as today under
  `withOwner(viewer)`. The shared half is one call to a `SECURITY DEFINER`
  function that returns only active shares of the viewer. The handler merges
  the two lists in application code. No policy changes.
- **Encryption:** decryption is keyed by the owner's id, which the definer
  function returns per row (section 5). No change to the codec.
- **Clients:** a recipient's PAT, agent or MCP client uses the same stream
  endpoints and the same `stream_id` as for its own streams, so nothing new
  has to be learned or configured.
- The cost is small: the stream list handler needs a merge, and the stream
  DTO gains two fields.

Merge order for the list: own streams first, then shared streams, each group
in its existing order. The owner list is not cursor-paginated today (limit
only), so a simple concatenation is enough. If cursor pagination is added
later, revisit.

### Endpoints

Owner share management (session/JWT only, CSRF on writes; PATs get 403):

| Method and path                            | Purpose                                          |
| ------------------------------------------ | ------------------------------------------------ |
| `POST /v1/streams/{id}/shares`             | Invite: `{email}` → 201 share (always `pending`) |
| `GET /v1/streams/{id}/shares`              | List shares with status, `last_read_at`          |
| `DELETE /v1/streams/{id}/shares/{shareId}` | Cancel invite or revoke; idempotent 204          |

Grantee invite handling (session/JWT only, CSRF on writes; PATs get 403, so a
token cannot accept or decline an invite):

| Method and path                                 | Purpose                             |
| ----------------------------------------------- | ----------------------------------- |
| `GET /v1/shares/incoming`                       | Pending invites (and active shares) |
| `POST /v1/shares/{shareId}/accept` · `/decline` | Respond                             |
| `DELETE /v1/shares/{shareId}`                   | Leave an active share               |

Stream reads (session/JWT **and owner PAT**; read-only):

| Method and path                 | Change                                                                                                                                                                                                                                       |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/streams`               | Returns own streams plus streams shared with the caller. Each item gains `shared: boolean` and, when shared, `owner: {display_name or email}`. Shared items omit `rules_json` and `ai_prompt`.                                               |
| `GET /v1/streams/{id}`          | Same, for one stream. A shared stream is readable only while the share is `active`.                                                                                                                                                          |
| `GET /v1/streams/{id}/messages` | If the caller owns the stream: unchanged. Otherwise if the caller has an `active` share: served through `app.shared_stream_page`. Otherwise `404`. Shared-stream messages omit device and SIM fields and keep sender, body, time, direction. |

- **PAT allow-list:** add `GET /v1/streams`, `GET /v1/streams/{id}` and
  `GET /v1/streams/{id}/messages` to `OWNER_PAT_READ_ALLOWLIST` and switch
  those three routes to `requireOwnerReadAuth`. All writes and all share
  management stay default-deny for PATs. This is a deliberate, listed
  extension of the default-deny rule from [STH-57](https://linear.app/sthuck/issue/STH-57/high-pat-scope-is-default-allow-requireuserauth-accepts-long-lived).
- `GET /v1/messages` **(whole inbox) is not changed.** Shared messages never
  appear there; the grantee reads a shared stream only through the stream
  endpoints.
- Unknown, foreign, pending, declined, revoked and expired shares all return
  the same `404`.

### MCP

The MCP server ([STH-34](https://linear.app/sthuck/issue/STH-34/mcp-server-list-streams-get-stream-messages-search-stream), Phase 6) is a thin layer over the REST API, so no
MCP-specific sharing logic is needed. Its tools `list_streams` and
`get_stream_messages` call the endpoints above and therefore return shared
streams too, with `shared` and `owner` passed through. The tool descriptions
and output schema note the two fields. If the MCP client authenticates with a
PAT it gets the same access as that PAT; share management is not exposed over
MCP.

### Stream-scoped agent keys (STH-26/27)

Agent keys and grants are not built yet. When they are, a grantee's agent can
be granted a stream shared with that grantee, and the grant check treats an
active share as a valid grant for reading. Phase 7 does not build agent keys.

### Cursor for polling ([STH-80](https://linear.app/sthuck/issue/STH-80/stream-resume-cursor-order-by-membership-sequence-not-message-received))

Stream reads are ordered by `received_at` today. An agent that polls a stream
for new messages with a `received_at` cursor can miss late-uploaded or
reclassified messages; [STH-80](https://linear.app/sthuck/issue/STH-80/stream-resume-cursor-order-by-membership-sequence-not-message-received) adds a membership-sequence resume cursor. Shared
stream reads use **the same cursor format and the same endpoint**, so once
[STH-80](https://linear.app/sthuck/issue/STH-80/stream-resume-cursor-order-by-membership-sequence-not-message-received) lands, agent polling of shared streams gets the fix for free. [STH-80](https://linear.app/sthuck/issue/STH-80/stream-resume-cursor-order-by-membership-sequence-not-message-received) is
not a blocker for sharing itself, but it should land before agent polling of
streams ([STH-27](https://linear.app/sthuck/issue/STH-27/agent-read-endpoints-for-streams-tenant-isolation-test-suite)) is built. The shared-read function must return whatever
sequence column [STH-80](https://linear.app/sthuck/issue/STH-80/stream-resume-cursor-order-by-membership-sequence-not-message-received) adds.

## 7. Authorization matrix

| Principal                     | Own streams/messages                | A shared stream's messages                                             | Manage shares (invite, revoke) | Accept / decline / leave |
| ----------------------------- | ----------------------------------- | ---------------------------------------------------------------------- | ------------------------------ | ------------------------ |
| Owner session/JWT             | yes                                 | n/a (it is their own)                                                  | yes                            | n/a                      |
| Grantee session/JWT           | yes                                 | yes, through `GET /v1/streams[/{id}][/messages]`, while `active`       | no                             | yes                      |
| Owner PAT                     | inbox allow-list + own stream reads | n/a                                                                    | no                             | no                       |
| Grantee PAT                   | own inbox allow-list                | **yes** (same stream endpoints, read-only)                             | no                             | no                       |
| Device credential             | upload only                         | no                                                                     | no                             | no                       |
| Agent keys / MCP (when built) | granted own streams                 | **yes**, through the same stream endpoints / MCP tools, while `active` | no                             | no                       |

The grantee's agents can read a shared stream only while the share is active.
Revoking the share cuts off the grantee and every credential of the grantee on
the next request. The grantee cannot grant anyone else.

## 8. Security and tenant-isolation risks

| Risk                            | Mitigation                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cross-tenant read               | RLS unchanged. Only `app.shared_stream_page` crosses tenants for messages; it requires an `active` share for the viewer and a membership join. Exhaustive tests (section 10).                                                                                                                                                                                                                                                       |
| Decrypting with the owner's key | The owner's id used for decryption comes from the definer function's result, only for rows that passed the share check. Tests check the grantee cannot get the owner's key material and cannot decrypt messages outside the shared stream.                                                                                                                                                                                          |
| PAT scope widening              | Only three read-only stream routes are added to the PAT allow-list; a test asserts that all share-management and write routes still return 403 for PATs.                                                                                                                                                                                                                                                                            |
| OTP / 2FA codes in shared SMS   | Accepted by design (Decided by Aviad 9 Dec): the recipient is meant to see OTPs. The Share dialog states that the recipient will see the stream's messages, including codes.                                                                                                                                                                                                                                                        |
| Account enumeration via invites | Uniform 201; internal-only `grantee_id`; same 404 for all non-accessible ids.                                                                                                                                                                                                                                                                                                                                                       |
| Invite spam / phishing text     | Owner limits: 20 invites/hour, 25 pending, 10 per stream, reusing `app.rate_limit_buckets`. Invites expire in 14 days.                                                                                                                                                                                                                                                                                                              |
| Claiming someone else's invite  | Accepted risk for v1 (Decided by Aviad 9 Dec): any signed-in user whose account email matches the invite can claim it. Claiming only makes the invite visible; access needs an explicit accept. The IdP controls who can hold an email. Verified-email claiming is deferred.                                                                                                                                                        |
| Scraping a shared stream        | Per-viewer limit 120 reads/min on shared-stream reads; page max 100; every page audited.                                                                                                                                                                                                                                                                                                                                            |
| Audit                           | Owner-scoped `audit_log` rows: `share.invite`, `share.revoke`, `share.accept`, `share.decline`, `share.leave`, `share.read` (`actor_type` = `user` or `agent`, `actor_id` = acting user or agent client, `stream_id`, `message_count`, `ip`). No bodies or emails in `action`. Audit UI is [STH-30](https://linear.app/sthuck/issue/STH-30/audit-log-write-path-ui-and-one-click-revoke); v1 also exposes `last_read_at` per share. |
| Logging                         | Never log bodies or invite emails; log share ids only.                                                                                                                                                                                                                                                                                                                                                                              |
| Deleted accounts                | Cascades, tested with `DeleteUserData`.                                                                                                                                                                                                                                                                                                                                                                                             |

## 9. Web UI

- **Streams (owner):** "Share" button on the stream page → dialog with the
  email field and a note that the recipient will see the stream's messages,
  including any codes; list of shares with status, last viewed, Revoke.
  Banner "This stream is shared with N people" on the rule editor. Depends on
  a streams page existing ([STH-25](https://linear.app/sthuck/issue/STH-25/web-ui-stream-builder-with-live-match-preview)).
- **Streams list (grantee):** streams shared with the user appear in the same
  list, with a "Shared by <owner>" label.
- **Shared with me (grantee):** new nav item with a pending-invite badge; list
  of invites (Accept / Decline) and accepted shares (Leave). The read-only
  message view uses the normal stream messages endpoint with a banner
  "Shared by X — read-only", infinite scroll, no rules.
- Empty and error states follow existing pages; no new dependencies.

## 10. Tests

- Domain unit tests: share state machine.
- Repository contract tests (fake + Postgres) for every new port method.
- RLS suite: `stream_shares` in the owned-table checks; function-level
  isolation tests: non-grantee, other grantee, pending, declined, revoked,
  expired, stale cursor after revoke, share on stream A cannot read stream B
  or the inbox, `viewer` spoofing impossible through HTTP.
- API tests: session, **PAT** and (when built) **agent/MCP** principals for
  the stream list and stream messages; shared streams appear marked `shared`
  with the owner; a revoked share disappears for the grantee's PAT too; PAT
  403 on share management; CSRF; uniform responses (enumeration); rate
  limits; exactly one audit row per read page; cascade on stream and user
  delete; `GET /v1/messages` never returns shared messages.
- Web: component tests for the dialog, invite list, shared view.

## 11. Android impact

**None.** Sharing is entirely backend + web. The device API, pairing, signing,
ingestion and the app UI do not change, no Android release is needed, and no
Android ticket is planned.

## 12. Delivery (Linear, Phase 7, priority Medium, no assignee; [STH-68](https://linear.app/sthuck/issue/STH-68/stream-sharing-adr-openapi-contract-and-docs) in Todo, the rest in Backlog)

1. [STH-68](https://linear.app/sthuck/issue/STH-68/stream-sharing-adr-openapi-contract-and-docs) ADR + OpenAPI contract + docs update
2. [STH-69](https://linear.app/sthuck/issue/STH-69/stream-sharing-stream-shares-migration-rls-wiring-and-security-definer) DB migration, RLS wiring, SECURITY DEFINER functions
3. [STH-70](https://linear.app/sthuck/issue/STH-70/stream-sharing-owner-api-to-invite-list-update-and-revoke-shares) Owner share-management API (+ audit, rate limits)
4. [STH-71](https://linear.app/sthuck/issue/STH-71/stream-sharing-grantee-invites-api-accept-decline-leave-and-login) Grantee invite API + login claim
5. [STH-73](https://linear.app/sthuck/issue/STH-73/stream-sharing-read-only-shared-stream-messages-api) Shared streams in the stream list/read API, PAT allow-list, MCP pass-through (+ audit)
6. [STH-74](https://linear.app/sthuck/issue/STH-74/stream-sharing-tenant-isolation-and-security-test-suite) Tenant-isolation and security test suite (session, PAT, MCP paths)
7. [STH-75](https://linear.app/sthuck/issue/STH-75/web-ui-share-dialog-and-share-list-on-the-stream-page) Web UI: owner Share dialog and share list
8. [STH-76](https://linear.app/sthuck/issue/STH-76/web-ui-shared-with-me-invites-and-read-only-shared-streams) Web UI: Shared with me

[STH-72](https://linear.app/sthuck/issue/STH-72/code-masking-module-for-shared-messages-otp2fa-codes) (code masking) is canceled.

## 13. Decisions (all settled)

**Decided by Aviad's review (9 Dec):**

1. **History — Decided (simplest option, per Aviad's request, 9 Dec):** the grantee sees exactly what the stream shows, including history. No cutoff, no opt-in flag.
2. **Email trust — Decided by Aviad 9 Dec:** no verified-email requirement in v1. Any signed-in user whose account email matches the invite can claim it. Verified-email claiming deferred.
3. **OTP masking — Decided by Aviad 9 Dec:** not needed. Removed from the design.
4. **Recipient's agents/PATs/MCP — Decided by Aviad 9 Dec:** must be able to read shared streams in v1, through the normal stream endpoints (marked `shared`, owner shown).

**Approved by Aviad 9 Dec, default kept:**

1. **Roles — Approved by Aviad 9 Dec, default kept:** read-only only in v1. Editor (change rules) later if wanted.
2. **Invite identity — Approved by Aviad 9 Dec, default kept:** email only, in-app invite, no outbound email in v1. SMTP notification can be added later.
3. **What the grantee sees — Approved by Aviad 9 Dec, default kept:** name, sender, body, time, direction only (no device, SIM, rules).
4. **Limits — Approved by Aviad 9 Dec, default kept:** 10 shares per stream, 25 pending per owner, 20 invites/hour, 14-day expiry.
5. **Search in shared streams — Approved by Aviad 9 Dec, default kept:** none in v1 (keeps scope small).
6. **Notifications for new shared messages (SSE/webhook/email) — Approved by Aviad 9 Dec, default kept:** out of scope.
7. **Architecture non-goal "Shared or team inboxes across owners" — Approved by Aviad 9 Dec, default kept, reworded:** kept; this is per-stream, read-only sharing, not inbox sharing. The non-goal now reads "Shared or team inboxes across owners (read-only sharing of individual streams is allowed: Phase 7)".
8. **Ordering — Approved by Aviad 9 Dec, default kept:** Phase 7 stays last (it only needs Phase 3 streams + the web UI).
