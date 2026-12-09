import type { LoaderFunctionArgs } from "react-router-dom";
import type { ApiClient } from "../api/client";
import type { CreateStreamShareRequest } from "../api/types";
import { createStreamShare, revokeStreamShare } from "./api";
import { runMutation } from "./loaders";
import { normalizeEmail } from "./share-email";

type Client = Pick<ApiClient, "get" | "post" | "patch" | "delete">;

/**
 * Deliberately carries nothing from the server response: the invite UI must look the same
 * whether or not the invitee already has an account.
 */
export type InviteSucceeded = { invited: true; email: string };
export type RevokeSucceeded = { revoked: true };

/** Router (not API) paths of the share action routes, for fetcher submissions. */
export const inviteActionPath = (streamId: string) =>
  `/streams/${encodeURIComponent(streamId)}/shares`;
export const revokeActionPath = (streamId: string, shareId: string) =>
  `${inviteActionPath(streamId)}/${encodeURIComponent(shareId)}`;

/** Narrow a share action result to a successful invite. */
export function isInviteSucceeded(data: unknown): data is InviteSucceeded {
  return typeof data === "object" && data !== null && "invited" in data;
}

export function isRevokeSucceeded(data: unknown): data is RevokeSucceeded {
  return typeof data === "object" && data !== null && "revoked" in data;
}

function requireParam(params: LoaderFunctionArgs["params"], name: string): string {
  const value = params[name];
  if (!value) throw new Response(`Missing ${name}`, { status: 400 });
  return value;
}

export const inviteShareAction =
  (api: Client) =>
  ({ request, params }: LoaderFunctionArgs) =>
    runMutation(async (): Promise<InviteSucceeded> => {
      const body = (await request.json()) as CreateStreamShareRequest;
      const email = normalizeEmail(body.email);
      await createStreamShare(api, requireParam(params, "streamId"), { email });
      return { invited: true, email };
    });

export const revokeShareAction =
  (api: Client) =>
  ({ params }: LoaderFunctionArgs) =>
    runMutation(async (): Promise<RevokeSucceeded> => {
      await revokeStreamShare(
        api,
        requireParam(params, "streamId"),
        requireParam(params, "shareId"),
      );
      return { revoked: true };
    });
