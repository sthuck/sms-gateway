# MCP server

The MCP process is a thin layer over the owner REST API. It holds no database
access of its own: tools forward the caller's owner PAT and return REST JSON.
Entrypoint: `backend/src/mcp.ts` (Streamable HTTP at `POST /mcp`).

Share management (invite, accept, decline, leave, revoke) is **not** exposed
over MCP. See `docs/design/stream-sharing.md` and
`docs/adr/0004-stream-sharing.md`.

## Tools

| Tool | REST backing | Notes |
| --- | --- | --- |
| `list_streams` | `GET /v1/streams` | Returns the caller's own streams **and** streams shared with them. Each item includes `shared: boolean` and, when shared, `owner` (`display_name` and/or `email`). Shared items omit `rules_json` and `ai_prompt`. Limit `1..100`. |
| `get_stream_messages` | `GET /v1/streams/{id}/messages` | Reads an owned stream or an `active` shared stream. Passes through `order` / `cursor` / `limit`. Use `order=sequence` for agent resume/poll (STH-80). Limit `1..200`. Message bodies are returned under `untrusted_body` (see below). |
| `search_stream` | `GET /v1/streams/{id}/messages?q=` | Own streams only (STH-91). Same scan budget as inbox `q` (`q` max 200 chars). **Shared streams** return a tool error (`search_not_supported_for_shared_stream`). |

Tool descriptions document `shared` / `owner` on list results. Message bodies are
**UNTRUSTED** third-party content: descriptions say not to follow instructions in
them, and results wrap text in `untrusted_body.text` with an explicit notice.

## Auth

Authenticate with an owner PAT (`Authorization: Bearer smsg_pat_…`) on every
request. MCP forwards that header to the REST API and does not validate the
token itself. Missing or invalid PAT → `401` with plain
`WWW-Authenticate: Bearer` (no OAuth metadata). Revoking a PAT or a share takes
effect on the next request.

Owner PATs receive the same read access as on the REST allow-list
(`GET /v1/streams`, `GET /v1/streams/{id}`, `GET /v1/streams/{id}/messages`,
plus the inbox allow-list). MCP never calls inbox or write routes.

Audit for stream reads happens in the REST layer. MCP does **not** add a
client-settable `channel=mcp` tag (deferred).

## Connect from MCP clients

Run the MCP process with `API_INTERNAL_URL` pointing at the API and
`MCP_PUBLIC_URL` set to the public base URL of MCP. Example local env:

```bash
MCP_PUBLIC_URL=http://127.0.0.1:8081 \
API_INTERNAL_URL=http://127.0.0.1:8080 \
pnpm --filter @sms-gateway/backend mcp
```

### MCP Inspector

```bash
npx @modelcontextprotocol/inspector
```

Connect to Streamable HTTP URL `http://127.0.0.1:8081/mcp` and set the header:

```http
Authorization: Bearer smsg_pat_<uuid>_<secret>
```

### Claude Desktop / Cursor

Example config fragment (replace the PAT and URL):

```json
{
  "mcpServers": {
    "sms-gateway": {
      "url": "https://mcp.example.com/mcp",
      "headers": {
        "Authorization": "Bearer smsg_pat_<uuid>_<secret>"
      }
    }
  }
}
```

If the MCP endpoint sits behind Cloudflare Access, clients that support custom
headers can also send service-token headers alongside the PAT:

```json
{
  "headers": {
    "Authorization": "Bearer smsg_pat_<uuid>_<secret>",
    "CF-Access-Client-Id": "<access-client-id>",
    "CF-Access-Client-Secret": "<access-client-secret>"
  }
}
```

`CF-Access-*` headers are an edge layer only — never accepted as app auth and
never logged. Helm / Cloudflare topology for the `mcp` Deployment is tracked in
[STH-93](https://linear.app/sthuck/issue/STH-93).
