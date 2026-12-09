# ADR 0004: Per-stream read-only sharing

## Status

Accepted (STH-68) — design approved by Aviad (9 Dec 2026)

## Context

Owners need to grant another signed-in user read access to one stream (a
saved filter over their encrypted inbox) without sharing the whole inbox,
devices, or stream rules. The grantee must be able to read that stream
through the same surfaces their own agents already use (session, owner PAT,
and later MCP). Tenant isolation today is a single RLS predicate
(`owner_id = app.current_owner_id()`) plus narrow `SECURITY DEFINER`
lookups for pre-owner auth. Widening RLS on `messages` / `streams` /
`stream_membership` would break that invariant.

Full design: [`docs/design/stream-sharing.md`](../design/stream-sharing.md)
(Phase 7). Source of truth in Linear:
[Stream sharing (Phase 7) design](https://linear.app/sthuck/document/stream-sharing-phase-7-design-5cc1313f9cf9).

## Decision

### Product decisions (Aviad, 9 Dec 2026)

| Topic | Decision |
| --- | --- |
| OTP / code masking | **Not needed.** Grantees see stream message bodies unredacted (including OTP/2FA codes). No masking module; [STH-72](https://linear.app/sthuck/issue/STH-72/code-masking-module-for-shared-messages-otp2fa-codes) canceled. |
| Email trust | **No verified-email claim in v1.** Any signed-in user whose account email matches the invite can claim it; verified-email claiming is deferred. |
| History | **Full history.** The grantee sees exactly what the stream shows, including messages from before accept. No accept-time cutoff and no per-share history flag. |
| Recipient agents / PATs / MCP | **Must read shared streams in v1.** Shared streams appear in the normal stream list and read endpoints, marked `shared` with the owner shown. |

### Formerly open questions (approved defaults, 9 Dec 2026)

| Topic | Decision |
| --- | --- |
| Roles | Read-only only in v1 (no editor role column yet). |
| Invite identity | Email-only in-app invites; no outbound email in v1. |
| Grantee-visible fields | Stream name + owner identity; per message: `id`, `sender`, `body`, `received_at`, `direction` only. |
| Limits | 10 shares per stream, 25 pending per owner, 20 invites/hour, 14-day invite expiry. |
| Search | No search in shared streams in v1. |
| Notifications | Out of scope (no SSE/webhook/email for new shared messages). |
| Architecture non-goal | Keep "Shared or team inboxes across owners", reworded to allow per-stream read-only sharing (Phase 7). |
| Phase order | Phase 7 stays last. |

### Access model

- Unit of sharing: one stream → one grantee per share row (`stream_shares`).
- Invite by email; uniform `201` whether or not an account exists (no
  enumeration). Access starts only after explicit accept (`active`).
- Stream reads stay on `GET /v1/streams`, `GET /v1/streams/{id}`, and
  `GET /v1/streams/{id}/messages`. Own streams and active shared streams are
  merged; shared entries set `shared: true` and `owner`, and omit rules /
  AI prompt. Unknown / pending / declined / revoked / expired → uniform
  `404`.
- Owner share management and grantee accept/decline/leave are **session or
  OIDC JWT only** (CSRF on writes). PATs get `403`.
- Extend `OWNER_PAT_READ_ALLOWLIST` with the three stream **read** routes
  above so a grantee's PAT/MCP client can read shared streams. Inbox
  `GET /v1/messages` is unchanged and never returns shared messages.

### Isolation: SECURITY DEFINER, not additive RLS

Keep the single `owner_isolation` policy on owned tables. Grantee-side
reads and invite state transitions go through narrow migrator-owned
`SECURITY DEFINER` functions (`EXECUTE` only to `sms_app`, pinned
`search_path`), the same pattern as device/login lookups:

- `app.share_list_incoming`, `app.shared_stream_list`
- `app.share_respond`, `app.share_leave`, `app.claim_pending_shares`
- `app.shared_stream_page` — sole cross-tenant message read; requires an
  `active` share; returns ciphertext + owner id for decrypt; audits the
  page in the same transaction

**Rejected for v1:** additive RLS policies on `streams` /
`stream_membership` / `messages` keyed on a viewer GUC. That would enforce
sharing in every query but widens three core policies and breaks the
single-predicate invariant CI asserts. Revisit only if shared reads
multiply.

Bodies stay encrypted under the **owner's** DEK; the shared-read path
decrypts with the owner id returned by the definer function for rows that
already passed the share check. No re-encryption and no new key material.

## Consequences

- Phase 7 delivers docs (this ADR + OpenAPI + design), then migration,
  owner/grantee APIs, shared stream reads + PAT allow-list, isolation
  tests, and web UI — see Linear milestone Phase 7.
- PAT default-deny gains three listed stream read routes; share management
  remains PAT-denied.
- Operators and clients must treat shared stream messages as full plaintext
  of the owner's matching SMS (including codes); the Share dialog must say
  so.
- MCP tools (`list_streams`, `get_stream_messages`) pass through `shared`
  and `owner` with no MCP-specific sharing logic (`docs/mcp.md`).
