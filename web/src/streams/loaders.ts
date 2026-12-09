import { redirect, type LoaderFunctionArgs } from "react-router-dom";
import { ApiError, type ApiClient } from "../api/client";
import type {
  CreateStreamRequest,
  OwnerDevice,
  PatchStreamRequest,
  PreviewStreamResponse,
  ProblemFieldError,
  SharedStream,
  Stream,
  StreamList,
  StreamMessageList,
  StreamShare,
} from "../api/types";
import { config } from "../config";
import { fetchAllDevices } from "../devices/fetch-all";
import {
  createStream,
  deleteStream,
  getStream,
  getStreamMessages,
  listStreams,
  listStreamShares,
  patchStream,
  previewStream,
} from "./api";
import { failureMessage, isUnauthorized } from "./failure";
import { hasIncompleteRules } from "./rules";
import { activeShareCount } from "./shares";
import { buildPreviewBody, draftFromStream } from "./stream-body";

type Client = Pick<ApiClient, "get" | "post" | "patch" | "delete">;

export type StreamsListData = StreamList;

export type StreamBuilderData = {
  stream: Stream | null;
  devices: OwnerDevice[];
  initialPreview: PreviewStreamResponse | null;
  /** Active shares of the stream; `null` when sharing is off or the count is unavailable. */
  activeShareCount: number | null;
};

export type OwnedDetailData = {
  shared: false;
  stream: Stream;
  messages: StreamMessageList;
  /** `null` when sharing is disabled. */
  shares: FetchOutcome<StreamShare[]> | null;
};

/** A stream shared with the caller: messages only, never rules. */
export type SharedDetailData = {
  shared: true;
  stream: SharedStream;
  messages: StreamMessageList;
};

export type StreamDetailData = OwnedDetailData | SharedDetailData;

/** Build-time feature switches, injected so loaders never read global config. */
export type StreamLoaderOptions = { sharingEnabled: boolean };

/** Result of a fetcher-driven read; failures are data so they never replace the whole page. */
export type FetchOutcome<T> =
  { ok: true; data: T } | { ok: false; message: string; status: number | null };

export type StreamActionFailure = {
  error: string;
  errors: ProblemFieldError[];
  status: number | null;
};

function requireId(params: LoaderFunctionArgs["params"]): string {
  const id = params.streamId;
  if (!id) throw new Response("Missing stream id", { status: 400 });
  return id;
}

function notFound(): ApiError {
  return new ApiError(404, "Stream not found.");
}

/** Reads that only make sense for owned streams (edit page, status polling). */
async function getOwnedStream(api: Client, id: string): Promise<Stream> {
  const stream = await getStream(api, id);
  if (stream.shared) throw notFound();
  return stream;
}

/** Streams shared with the caller are hidden entirely while sharing is switched off. */
export const streamsListLoader =
  (api: Client, { sharingEnabled }: StreamLoaderOptions) =>
  async (): Promise<StreamsListData> => {
    const list = await listStreams(api);
    return sharingEnabled ? list : { ...list, streams: list.streams.filter((s) => !s.shared) };
  };

export const streamBuilderLoader =
  (api: Client, { sharingEnabled }: StreamLoaderOptions) =>
  async ({ params, request }: LoaderFunctionArgs): Promise<StreamBuilderData> => {
    const devicesRequest = fetchAllDevices(api).catch(() => [] as OwnerDevice[]);
    const streamRequest = params.streamId
      ? getOwnedStream(api, params.streamId)
      : Promise.resolve(null);
    // Only owners can list shares; a stream shared with the caller never gets here (404 above).
    const sharesRequest = streamRequest.then((stream) =>
      sharingEnabled && stream ? settle(() => listShares(api, stream.id)) : null,
    );
    // A failed stream read is thrown below; this derived promise must not become unhandled.
    sharesRequest.catch(() => undefined);
    const stream = await streamRequest;
    const [devices, initialPreview, shares] = await Promise.all([
      devicesRequest,
      loadInitialPreview(api, stream, request.signal),
      sharesRequest,
    ]);
    return {
      stream,
      devices,
      initialPreview,
      activeShareCount: shares?.ok ? activeShareCount(shares.data) : null,
    };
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

async function listShares(api: Client, streamId: string): Promise<StreamShare[]> {
  return (await listStreamShares(api, streamId)).shares;
}

export const streamDetailLoader =
  (api: Client, { sharingEnabled }: StreamLoaderOptions) =>
  async ({ params }: LoaderFunctionArgs): Promise<StreamDetailData> => {
    const id = requireId(params);
    const streamRequest = getStream(api, id);
    const messagesRequest = getStreamMessages(api, id);
    // Only the owner can list shares, so this waits for the stream to know who owns it.
    const sharesRequest = streamRequest.then((stream) =>
      sharingEnabled && !stream.shared ? settle(() => listShares(api, id)) : null,
    );
    const [stream, messages, shares] = await Promise.all([
      streamRequest,
      messagesRequest,
      sharesRequest,
    ]);
    if (!stream.shared) return { shared: false, stream, messages, shares };
    if (!sharingEnabled) throw notFound();
    return { shared: true, stream, messages };
  };

/** Everything except 401 becomes data, so one failed poll or fetch never replaces the page. */
export async function settle<T>(read: () => Promise<T>): Promise<FetchOutcome<T>> {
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
    settle(() => getOwnedStream(api, requireId(params)));

export async function runMutation<T>(mutate: () => Promise<T>): Promise<T | StreamActionFailure> {
  try {
    return await mutate();
  } catch (error) {
    const message = isUnauthorized(error) ? null : failureMessage(error);
    if (message === null) throw error;
    return {
      error: message,
      errors: error instanceof ApiError ? (error.problem?.errors ?? []) : [],
      status: error instanceof ApiError ? error.status : null,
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
