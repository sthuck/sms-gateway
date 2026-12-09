import type { ApiClient } from "../api/client";
import type { AiOptout, AiOptoutList, CreateAiOptoutRequest } from "../api/types";

type Client = Pick<ApiClient, "get" | "post" | "delete">;

/** Server limits from `docs/contracts/user-api.yaml` (`POST /v1/ai-optouts`). */
export const MAX_AI_OPTOUT_PATTERN_LEN = 65;
export const MAX_AI_OPTOUTS_PER_OWNER = 100;

export const AI_OPTOUTS_PATH = "/v1/ai-optouts";

export const listAiOptouts = (api: Client) => api.get<AiOptoutList>(AI_OPTOUTS_PATH);

export const createAiOptout = (api: Client, body: CreateAiOptoutRequest) =>
  api.post<AiOptout>(AI_OPTOUTS_PATH, body);

export const deleteAiOptout = (api: Client, id: string) =>
  api.delete<void>(`${AI_OPTOUTS_PATH}/${encodeURIComponent(id)}`);
