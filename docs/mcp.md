# MCP server (planned, STH-34)

The MCP process is a thin layer over the owner REST API. It holds no database
access of its own: tools forward the caller's credential and return REST
JSON. Implementation is still backlog ([STH-34](https://linear.app/sthuck/issue/STH-34/mcp-server-list-streams-get-stream-messages-search-stream));
the entrypoint today is a stub (`backend/src/mcp.ts`).

Share management (invite, accept, decline, leave, revoke) is **not** exposed
over MCP. See `docs/design/stream-sharing.md` and
`docs/adr/0004-stream-sharing.md`.

## Planned tools

| Tool                  | REST backing                    | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_streams`        | `GET /v1/streams`               | Returns the caller's own streams **and** streams shared with them. Each item includes `shared: boolean` and, when shared, `owner` (`display_name` and/or `email`). Shared items omit `rules_json` and `ai_prompt`.                                                                                                                                                                                                                                                                                                                                                                                |
| `get_stream_messages` | `GET /v1/streams/{id}/messages` | Reads an owned stream or an `active` shared stream. Passes through `order` / `cursor` / `limit` from the tool args. Use `order=sequence` for agent resume/poll (STH-80): ascending `membership_seq`, opaque resume `cursor`, always-returned `next_cursor`. Default `order=received_at` is newest-first browse. Each message includes `membership_seq`. Sequence mode is append-only (no removal tombstones); upsert by message `id`. Shared pages include `id`, `sender`, `body`, `received_at`, `direction`, and `membership_seq` only. Unknown / inactive shares → same uniform `404` as REST. |
| `search_stream`       | (stream-scoped search)          | Own streams only when built. **Shared streams have no search in v1.**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

Tool descriptions and output schemas must document `shared` and `owner` on
stream list/get results so MCP clients can distinguish owned vs shared
entries without a separate shared-streams API.

## Auth

If the MCP client authenticates with an owner PAT, it receives the same
read access as that PAT (`GET /v1/streams`, `GET /v1/streams/{id}`,
`GET /v1/streams/{id}/messages`, plus the inbox allow-list). Revoking a
share cuts off the grantee's PAT and MCP clients on the next request.
