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
export type FetchOutcome<T> = { ok: true; data: T } | { ok: false; message: string };

export type StreamActionFailure = { error: string; errors: ProblemFieldError[] };

function requireId(params: LoaderFunctionArgs["params"]): string {
  const id = params.streamId;
  if (!id) throw new Response("Missing stream id", { status: 400 });
  return id;
}

export const streamsListLoader = (api: Client) => (): Promise<StreamsListData> => listStreams(api);

export const streamBuilderLoader =
  (api: Client) =>
  async ({ params }: LoaderFunctionArgs): Promise<StreamBuilderData> => {
    const [stream, devices] = await Promise.all([
      params.streamId ? getStream(api, params.streamId) : Promise.resolve(null),
      fetchAllDevices(api).catch(() => [] as OwnerDevice[]),
    ]);
    return { stream, devices, initialPreview: await loadInitialPreview(api, stream) };
  };

async function loadInitialPreview(
  api: Client,
  stream: Stream | null,
): Promise<PreviewStreamResponse | null> {
  if (!stream || stream.rules_json.length === 0 || hasIncompleteRules(stream.rules_json)) {
    return null;
  }
  try {
    return await previewStream(
      api,
      buildPreviewBody(draftFromStream(stream), config.streamPreviewLimit),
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

/** Failures other than 401 become data; 401 is rethrown so the session handler takes over. */
async function settle<T>(read: () => Promise<T>): Promise<FetchOutcome<T>> {
  try {
    return { ok: true, data: await read() };
  } catch (error) {
    if (error instanceof ApiError && error.status !== 401) {
      return { ok: false, message: error.message };
    }
    throw error;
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
    if (error instanceof ApiError && error.status !== 401) {
      return { error: error.message, errors: error.problem?.errors ?? [] };
    }
    throw error;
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
