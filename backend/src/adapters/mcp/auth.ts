import { parseOwnerPatTokenId } from "../../domain/auth/access-token.js";
import { GatewayApiError, type GatewayApiClient } from "./api-client.js";

/** Exact WWW-Authenticate value for MCP PAT challenges (no OAuth metadata). */
export const MCP_WWW_AUTHENTICATE = "Bearer";

export type McpAuthSuccess = {
  /** Full Authorization header value to forward upstream. */
  authorization: string;
};

export type McpAuthFailure = {
  status: 401 | 502 | 503;
  wwwAuthenticate?: typeof MCP_WWW_AUTHENTICATE;
  detail: string;
};

/**
 * Local format gate: must be `Bearer smsg_pat_<uuid>_<secret>`.
 * Does not hash or look up the token — that stays in the API.
 */
export function parseMcpBearerAuthorization(header: string | undefined): McpAuthSuccess | null {
  if (!header) return null;
  const match = /^(Bearer)\s+(\S+)\s*$/i.exec(header.trim());
  if (!match) return null;
  const token = match[2]!;
  if (parseOwnerPatTokenId(token) === null) return null;
  // Normalise scheme casing for upstream forwarding.
  return { authorization: `Bearer ${token}` };
}

/**
 * Forward the PAT to a cheap allow-listed API route. Maps API outcomes to MCP
 * HTTP statuses without leaking token material.
 */
export async function verifyPatViaApi(options: {
  api: GatewayApiClient;
  authorization: string;
  clientIp: string;
  signal?: AbortSignal;
}): Promise<McpAuthFailure | null> {
  try {
    await options.api.assertPatAllowed({
      authorization: options.authorization,
      clientIp: options.clientIp,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
    return null;
  } catch (err) {
    if (err instanceof GatewayApiError) {
      if (err.kind === "unauthorized" || err.kind === "forbidden") {
        return {
          status: 401,
          wwwAuthenticate: MCP_WWW_AUTHENTICATE,
          detail: "Invalid or revoked access token",
        };
      }
      if (err.kind === "timeout" || err.kind === "network") {
        return {
          status: 503,
          detail: "Upstream API unavailable",
        };
      }
      return {
        status: 502,
        detail: "Upstream API error",
      };
    }
    return {
      status: 503,
      detail: "Upstream API unavailable",
    };
  }
}

/**
 * Origin allow-list for DNS-rebinding protection.
 * Missing Origin (non-browser clients) is allowed. Present but not listed → deny.
 */
export function isOriginAllowed(
  originHeader: string | undefined,
  allowedOrigins: readonly string[],
): boolean {
  if (originHeader === undefined || originHeader === "") {
    return true;
  }
  return allowedOrigins.includes(originHeader);
}
