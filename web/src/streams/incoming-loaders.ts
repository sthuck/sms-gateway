import type { LoaderFunctionArgs } from "react-router-dom";
import type { ApiClient } from "../api/client";
import type { IncomingShare } from "../api/types";
import { acceptShare, declineShare, leaveShare, listIncomingShares } from "./api";
import { pendingInviteCount } from "./incoming";
import { runMutation, settle, type FetchOutcome } from "./loaders";

type Client = Pick<ApiClient, "get" | "post" | "patch" | "delete">;

export type SharedWithMeData = { incoming: FetchOutcome<IncomingShare[]> };

/** Count shown on the nav badge; `null` when it cannot be determined. */
export type PendingInvitesData = { pendingInvites: number | null };

const listShares = async (api: Client) => (await listIncomingShares(api)).shares;

export const sharedWithMeLoader = (api: Client) => async (): Promise<SharedWithMeData> => ({
  incoming: await settle(() => listShares(api)),
});

/**
 * Runs in the app layout, before the session may be known, so it must never fail the page:
 * any error just hides the count.
 */
export const pendingInvitesLoader = (api: Client) => async (): Promise<PendingInvitesData> => {
  try {
    return { pendingInvites: pendingInviteCount(await listShares(api), Date.now()) };
  } catch {
    return { pendingInvites: null };
  }
};

export type IncomingActionDone = { done: "accepted" | "declined" | "left" };

/** Router (not API) paths of the incoming share action routes, for fetcher submissions. */
export const incomingActionPath = (shareId: string, action?: "accept" | "decline") =>
  `/shared/${encodeURIComponent(shareId)}${action ? `/${action}` : ""}`;

function requireShareId(params: LoaderFunctionArgs["params"]): string {
  const id = params.shareId;
  if (!id) throw new Response("Missing share id", { status: 400 });
  return id;
}

export const acceptShareAction =
  (api: Client) =>
  ({ params }: LoaderFunctionArgs) =>
    runMutation(async (): Promise<IncomingActionDone> => {
      await acceptShare(api, requireShareId(params));
      return { done: "accepted" };
    });

export const declineShareAction =
  (api: Client) =>
  ({ params }: LoaderFunctionArgs) =>
    runMutation(async (): Promise<IncomingActionDone> => {
      await declineShare(api, requireShareId(params));
      return { done: "declined" };
    });

export const leaveShareAction =
  (api: Client) =>
  ({ params }: LoaderFunctionArgs) =>
    runMutation(async (): Promise<IncomingActionDone> => {
      await leaveShare(api, requireShareId(params));
      return { done: "left" };
    });

export function isIncomingDone(data: unknown): data is IncomingActionDone {
  return typeof data === "object" && data !== null && "done" in data;
}
