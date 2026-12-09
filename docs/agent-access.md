# Agent access (owner PATs)

Long-lived personal access tokens let a script or AI agent **read** an owner's
SMS inbox and streams (including streams shared with that owner). PATs are
read-only: they cannot write, manage tokens, manage shares, accept/decline
invites, or revoke devices (`403 forbidden`). See
`docs/design/stream-sharing.md`.

## Create a token

Requires a browser session (or OIDC JWT) — not another PAT.

```bash
curl -sS -X POST "$BASE/v1/tokens" \
  -H "Cookie: sms_session=$SESSION" \
  -H "X-CSRF-Token: $CSRF" \
  -H "Origin: $BASE" \
  -H "Content-Type: application/json" \
  -d '{"name":"agent-reader","expires_in_days":90}'
# → { "id":"…", "name":"agent-reader", "token":"smsg_pat_<uuid>_<secret>",
#     "expires_at":"…", "access_headers":{…}, … }
# Response sets `Cache-Control: no-store`. Store `token` once; it is never returned again.
# `access_headers` is included only when agent tunnel headers are configured
# (`AGENT_CF_ACCESS_CLIENT_ID`/`AGENT_CF_ACCESS_CLIENT_SECRET`, or shared `CF_ACCESS_CLIENT_ID`/`CF_ACCESS_CLIENT_SECRET`).
# expires_in_days: 1..366, or null/omit for no expiry. Expired → same 401 as revoked.
```

## Read messages

```bash
export TOKEN='smsg_pat_…'
curl -sS -H "Authorization: Bearer $TOKEN" \
  "$BASE/v1/messages?limit=100"
```

If your deployment enforces Cloudflare Access service tokens (`access_headers`
returned at creation time), pass those headers alongside `Authorization`:

```bash
curl -sS -H "Authorization: Bearer $TOKEN" \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  "$BASE/v1/messages?limit=100"
```

### Cursor pagination

```bash
CURSOR=
while :; do
  RESP=$(curl -sS -H "Authorization: Bearer $TOKEN" \
    "$BASE/v1/messages?limit=100${CURSOR:+&cursor=$CURSOR}")
  echo "$RESP" | jq '.messages'
  CURSOR=$(echo "$RESP" | jq -r '.next_cursor // empty')
  [ -z "$CURSOR" ] && break
done
```

### Search, device, and date filters

```bash
# Substring search on decrypted body
curl -sS -H "Authorization: Bearer $TOKEN" \
  --get "$BASE/v1/messages" --data-urlencode "q=OTP" --data-urlencode "limit=50"

# Device + date range
curl -sS -H "Authorization: Bearer $TOKEN" \
  "$BASE/v1/messages?device_id=$DEVICE_ID&received_after=2026-01-01T00:00:00Z&received_before=2026-02-01T00:00:00Z"
```

### Search budget (`200` + `next_cursor`)

When `q` is set, each request decrypts a bounded scan window. Hitting the scan
or time budget with fewer than `limit` matches still returns **HTTP 200** with a
`next_cursor` past the scanned window. Keep following `next_cursor` until it is
null — do not treat a short page as the end of results.

## List streams (own + shared)

```bash
curl -sS -H "Authorization: Bearer $TOKEN" "$BASE/v1/streams?limit=50"
```

Each item includes `shared`. Shared streams also set `owner` and omit
`rules_json` / `ai_prompt`. Read messages with
`GET /v1/streams/{id}/messages` (same PAT). Share invite/accept/revoke
routes reject PATs with `403`.

## List devices

```bash
curl -sS -H "Authorization: Bearer $TOKEN" "$BASE/v1/devices?limit=50"
```

### Cursor pagination

Devices are newest-first (`created_at DESC, id DESC`). Follow `next_cursor`
until null:

```bash
CURSOR=
while :; do
  RESP=$(curl -sS -H "Authorization: Bearer $TOKEN" \
    "$BASE/v1/devices?limit=50${CURSOR:+&cursor=$CURSOR}")
  echo "$RESP" | jq '.devices'
  CURSOR=$(echo "$RESP" | jq -r '.next_cursor // empty')
  [ -z "$CURSOR" ] && break
done
```

## Revoke

```bash
curl -sS -X DELETE "$BASE/v1/tokens/$TOKEN_ID" \
  -H "Cookie: sms_session=$SESSION" \
  -H "X-CSRF-Token: $CSRF" \
  -H "Origin: $BASE"
# Idempotent 204. Unknown / other-owner id → 404.
```
