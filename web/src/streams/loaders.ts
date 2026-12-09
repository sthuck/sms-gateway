import { redirect, type LoaderFunctionArgs } from "react-router-dom";
import { ApiError, type ApiClient } from "../api/client";
import type {
  CreateStreamRequest,
  OwnerDevice,
  PatchStreamRequest,
  PreviewStreamResponse,
  ProblemFieldError,
  Stream,
  StreamList,
  StreamMessageList,
} from "../api/types";
import { config } from "../config";
import { fetchAllDevices } from "../devices/fetch-all";
import {
  createStream,
  deleteStream,
  getStream,
  getStreamMessages,
  listStreams,
  patchStream,
  previewStream,
} from "./api";
import { failureMessage, isUnauthorized } from "./failure";
import { hasIncompleteRules } from "./rules";
import { buildPreviewBody, draftFromStream } from "./stream-body";

type Client = Pick<ApiClient, "get" | "post" | "patch" | "delete">;

export type StreamsListData = StreamList;

export type StreamBuilderData = {
  stream: Stream | null;
  devices: OwnerDevice[];
  initialPreview: PreviewStreamResponse | null;
};

export type StreamDetailData = {
  stream: Stream;
  messages: StreamMessageList;
};

/** Result of a fetcher-driven read; failures are data so they never replace the whole page. */
export type FetchOutcome<T> =
  { ok: true; data: T } | { ok: false; message: string; status: number | null };

export type StreamActionFailure = { error: string; errors: ProblemFieldError[] };

function requireId(params: LoaderFunctionArgs["params"]): string {
  const id = params.streamId;
  if (!id) throw new Response("Missing stream id", { status: 400 });
  return id;
}

export const streamsListLoader = (api: Client) => (): Promise<StreamsListData> => listStreams(api);

export const streamBuilderLoader =
  (api: Client) =>
  async ({ params, request }: LoaderFunctionArgs): Promise<StreamBuilderData> => {
    const devicesRequest = fetchAllDevices(api).catch(() => [] as OwnerDevice[]);
    const stream = params.streamId ? await getStream(api, params.streamId) : null;
    const [devices, initialPreview] = await Promise.all([
      devicesRequest,
      loadInitialPreview(api, stream, request.signal),
    ]);
    return { stream, devices, initialPreview };
  };

async function loadInitialPreview(
  api: Client,
  stream: Stream | null,
  signal: AbortSignal,
): Promise<PreviewStreamResponse | null> {
  if (!stream || stream.rules_json.length === 0 || hasIncompleteRules(stream.rules_json)) {
    return null;
  }
  try {
    return await previewStream(
      api,
      buildPreviewBody(draftFromStream(stream), config.streamPreviewLimit),
      { signal },
    );
  } catch {
    return null;
  }
}

export const streamDetailLoader =
  (api: Client) =>
  async ({ params }: LoaderFunctionArgs): Promise<StreamDetailData> => {
    const id = requireId(params);
    const [stream, messages] = await Promise.all([getStream(api, id), getStreamMessages(api, id)]);
    return { stream, messages };
  };

/** Everything except 401 becomes data, so one failed poll or fetch never replaces the page. */
async function settle<T>(read: () => Promise<T>): Promise<FetchOutcome<T>> {
  try {
    return { ok: true, data: await read() };
  } catch (error) {
    const message = isUnauthorized(error) ? null : failureMessage(error);
    if (message === null) throw error;
    return { ok: false, message, status: error instanceof ApiError ? error.status : null };
  }
}

export const streamMessagesLoader =
  (api: Client) =>
  ({ params, request }: LoaderFunctionArgs): Promise<FetchOutcome<StreamMessageList>> => {
    const cursor = new URL(request.url).searchParams.get("cursor");
    return settle(() => getStreamMessages(api, requireId(params), cursor));
  };

export const streamStatusLoader =
  (api: Client) =>
  ({ params }: LoaderFunctionArgs): Promise<FetchOutcome<Stream>> =>
    settle(() => getStream(api, requireId(params)));

async function runMutation(
  mutate: () => Promise<Response>,
): Promise<Response | StreamActionFailure> {
  try {
    return await mutate();
  } catch (error) {
    const message = isUnauthorized(error) ? null : failureMessage(error);
    if (message === null) throw error;
    return {
      error: message,
      errors: error instanceof ApiError ? (error.problem?.errors ?? []) : [],
    };
  }
}

export const createStreamAction =
  (api: Client) =>
  ({ request }: { request: Request }) =>
    runMutation(async () => {
      const body = (await request.json()) as CreateStreamRequest;
      const created = await createStream(api, body);
      return redirect(`/streams/${created.id}`);
    });

export const patchStreamAction =
  (api: Client) =>
  ({ request, params }: LoaderFunctionArgs) =>
    runMutation(async () => {
      const id = requireId(params);
      const body = (await request.json()) as PatchStreamRequest;
      await patchStream(api, id, body);
      return redirect(`/streams/${id}`);
    });

export const deleteStreamAction =
  (api: Client) =>
  ({ params }: LoaderFunctionArgs) =>
    runMutation(async () => {
      await deleteStream(api, requireId(params));
      return redirect("/streams");
    });
