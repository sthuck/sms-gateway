/** Placeholder shown wherever a token belongs. Never embed a real token in docs or tests. */
export const TOKEN_PLACEHOLDER = "<YOUR_TOKEN>";
export const STREAM_ID_PLACEHOLDER = "<STREAM_ID>";
export const CURSOR_PLACEHOLDER = "<NEXT_CURSOR>";

const AUTH_HEADER = `Authorization: Bearer ${TOKEN_PLACEHOLDER}`;

export function mcpUrl(origin: string): string {
  return `${origin}/mcp`;
}

function curl(url: string, extraHeaders: readonly string[] = []): string {
  const headers = [AUTH_HEADER, ...extraHeaders].map((header) => `-H "${header}"`);
  return [`curl -sS ${headers.join(" ")} \\`, `  "${url}"`].join("\n");
}

/** `GET /v1/streams` (`limit` 1..200, own streams first, then streams shared with you). */
export function listStreamsCurl(origin: string): string {
  return curl(`${origin}/v1/streams?limit=50`);
}

/** `GET /v1/streams/{id}/messages` newest first, `limit` 1..200. */
export function streamMessagesCurl(origin: string): string {
  return curl(`${origin}/v1/streams/${STREAM_ID_PLACEHOLDER}/messages?limit=50`);
}

/** Pass the previous page's `next_cursor` as `cursor`; it is `null` on the last page. */
export function streamPagingCurl(origin: string): string {
  return curl(
    `${origin}/v1/streams/${STREAM_ID_PLACEHOLDER}/messages?limit=50&cursor=${CURSOR_PLACEHOLDER}`,
  );
}

/** Substring search over message bodies (`q`, up to 200 characters; own streams only). */
export function streamSearchCurl(origin: string): string {
  return curl(`${origin}/v1/streams/${STREAM_ID_PLACEHOLDER}/messages?q=code&limit=50`);
}

/** Resume/poll in ascending order; `next_cursor` is always set so you can keep polling. */
export function streamResumeCurl(origin: string): string {
  return curl(
    `${origin}/v1/streams/${STREAM_ID_PLACEHOLDER}/messages?order=sequence&cursor=${CURSOR_PLACEHOLDER}`,
  );
}

/** The same call behind Cloudflare Access: add the service-token headers. */
export function accessHeadersCurl(origin: string): string {
  return curl(`${origin}/v1/streams?limit=50`, [
    "CF-Access-Client-Id: <ACCESS_CLIENT_ID>",
    "CF-Access-Client-Secret: <ACCESS_CLIENT_SECRET>",
  ]);
}

type McpOptions = { withAccessHeaders?: boolean };

/** Header-based Streamable HTTP config, the shape docs/mcp.md gives for every client. */
export function mcpConfigJson(origin: string, options: McpOptions = {}): string {
  const headers: Record<string, string> = { Authorization: `Bearer ${TOKEN_PLACEHOLDER}` };
  if (options.withAccessHeaders) {
    headers["CF-Access-Client-Id"] = "<ACCESS_CLIENT_ID>";
    headers["CF-Access-Client-Secret"] = "<ACCESS_CLIENT_SECRET>";
  }
  return JSON.stringify(
    { mcpServers: { "sms-gateway": { url: mcpUrl(origin), headers } } },
    null,
    2,
  );
}

export function mcpHttpExample(origin: string): string {
  const host = new URL(origin).host;
  return [
    "POST /mcp HTTP/1.1",
    `Host: ${host}`,
    AUTH_HEADER,
    "Content-Type: application/json",
    "Accept: application/json, text/event-stream",
  ].join("\n");
}
