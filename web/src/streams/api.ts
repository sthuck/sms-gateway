import type { ApiClient, RequestOptions } from "../api/client";
import type {
  AnyStream,
  Stream,
  CreateStreamRequest,
  CreateStreamShareRequest,
  PatchStreamRequest,
  PreviewStreamRequest,
  IncomingShare,
  IncomingShareList,
  PreviewStreamResponse,
  StreamList,
  StreamMessageList,
  CreatedStreamShare,
  StreamShareList,
} from "../api/types";

export const STREAM_LIST_LIMIT = 100;
export const STREAM_MESSAGES_LIMIT = 50;

type Client = Pick<ApiClient, "get" | "post" | "patch" | "delete">;

export function streamPath(id: string): string {
  return `/v1/streams/${encodeURIComponent(id)}`;
}

export function streamMessagesPath(id: string, cursor?: string | null): string {
  const params = new URLSearchParams({ limit: String(STREAM_MESSAGES_LIMIT) });
  if (cursor) params.set("cursor", cursor);
  return `${streamPath(id)}/messages?${params.toString()}`;
}

export const listStreams = (api: Client) =>
  api.get<StreamList>(`/v1/streams?limit=${STREAM_LIST_LIMIT}`);

export const getStream = (api: Client, id: string) => api.get<AnyStream>(streamPath(id));

export const getStreamMessages = (api: Client, id: string, cursor?: string | null) =>
  api.get<StreamMessageList>(streamMessagesPath(id, cursor));

export const createStream = (api: Client, body: CreateStreamRequest) =>
  api.post<Stream>("/v1/streams", body);

export const patchStream = (api: Client, id: string, body: PatchStreamRequest) =>
  api.patch<Stream>(streamPath(id), body);

export const deleteStream = (api: Client, id: string) => api.delete<void>(streamPath(id));

export const previewStream = (api: Client, body: PreviewStreamRequest, options?: RequestOptions) =>
  api.post<PreviewStreamResponse>("/v1/streams:preview", body, options);

export const sharesPath = (streamId: string) => `${streamPath(streamId)}/shares`;

export const listStreamShares = (api: Client, streamId: string, options?: RequestOptions) =>
  api.get<StreamShareList>(sharesPath(streamId), options);

export const createStreamShare = (api: Client, streamId: string, body: CreateStreamShareRequest) =>
  api.post<CreatedStreamShare>(sharesPath(streamId), body);

export const revokeStreamShare = (api: Client, streamId: string, shareId: string) =>
  api.delete<void>(`${sharesPath(streamId)}/${encodeURIComponent(shareId)}`);

export const listIncomingShares = (api: Client) =>
  api.get<IncomingShareList>("/v1/shares/incoming");

export const acceptShare = (api: Client, shareId: string) =>
  api.post<IncomingShare>(`/v1/shares/${encodeURIComponent(shareId)}/accept`);

export const declineShare = (api: Client, shareId: string) =>
  api.post<IncomingShare>(`/v1/shares/${encodeURIComponent(shareId)}/decline`);

export const leaveShare = (api: Client, shareId: string) =>
  api.delete<void>(`/v1/shares/${encodeURIComponent(shareId)}`);
