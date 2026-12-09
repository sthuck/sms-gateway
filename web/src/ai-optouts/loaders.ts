import type { LoaderFunctionArgs } from "react-router-dom";
import type { ApiClient } from "../api/client";
import type { AiOptout, CreateAiOptoutRequest } from "../api/types";
import { runMutation, settle, type FetchOutcome } from "../streams/loaders";
import { createAiOptout, deleteAiOptout, listAiOptouts } from "./api";

type Client = Pick<ApiClient, "get" | "post" | "delete">;

export type AiOptoutsData = { optouts: FetchOutcome<AiOptout[]> };

export type OptoutCreated = { created: true; pattern: string };
export type OptoutDeleted = { deleted: true };

/** Router (not API) paths of the opt-out routes, for fetcher submissions. */
export const AI_OPTOUTS_ROUTE = "/settings/ai-optouts";
export const optoutRoute = (id: string) => `${AI_OPTOUTS_ROUTE}/${encodeURIComponent(id)}`;

export function isOptoutCreated(data: unknown): data is OptoutCreated {
  return typeof data === "object" && data !== null && "created" in data;
}

export function isOptoutDeleted(data: unknown): data is OptoutDeleted {
  return typeof data === "object" && data !== null && "deleted" in data;
}

/** The list is data, not a throw, so a failed load shows inline instead of an error page. */
export const aiOptoutsLoader = (api: Client) => async (): Promise<AiOptoutsData> => ({
  optouts: await settle(async () => (await listAiOptouts(api)).optouts),
});

export const createAiOptoutAction =
  (api: Client) =>
  ({ request }: LoaderFunctionArgs) =>
    runMutation(async (): Promise<OptoutCreated> => {
      const body = (await request.json()) as CreateAiOptoutRequest;
      const pattern = body.pattern.trim();
      await createAiOptout(api, { pattern });
      return { created: true, pattern };
    });

export const deleteAiOptoutAction =
  (api: Client) =>
  ({ params }: LoaderFunctionArgs) =>
    runMutation(async (): Promise<OptoutDeleted> => {
      const id = params.optoutId;
      if (!id) throw new Response("Missing opt-out id", { status: 400 });
      await deleteAiOptout(api, id);
      return { deleted: true };
    });
