import type { ApiClient } from "../api/client";
import type {
  PreviewStreamResponse,
  Stream,
  StreamMessage,
  StreamMessageList,
  StreamShare,
} from "../api/types";

export function makeStream(overrides: Partial<Stream> = {}): Stream {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Bank alerts",
    mode: "rules",
    rules_json: [{ type: "sender_prefix", value: "BANK" }],
    ai_prompt: null,
    version: 1,
    backfill_status: "completed",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

export function makeStreamMessage(
  id: string,
  overrides: Partial<StreamMessage> = {},
): StreamMessage {
  return {
    id,
    sender: "BANK",
    body: `Message ${id}`,
    received_at: "2026-12-02T10:00:00.000Z",
    device_id: "22222222-2222-4222-8222-222222222222",
    sim_slot: 0,
    direction: "inbound",
    matched_by: "rule",
    confidence: null,
    stream_version: 1,
    ...overrides,
  };
}

export function makeMessagePage(ids: string[], nextCursor: string | null): StreamMessageList {
  return { messages: ids.map((id) => makeStreamMessage(id)), next_cursor: nextCursor, limit: 50 };
}

export function makePreview(overrides: Partial<PreviewStreamResponse> = {}): PreviewStreamResponse {
  return {
    matches: [],
    evaluated: 10,
    matched: 0,
    ai_evaluated: false,
    note: null,
    limit: 200,
    ...overrides,
  };
}

export type MockApi = Pick<ApiClient, "get" | "post" | "patch" | "delete">;

export function makeShare(overrides: Partial<StreamShare> = {}): StreamShare {
  return {
    id: "55555555-5555-4555-8555-555555555555",
    stream_id: "11111111-1111-4111-8111-111111111111",
    invitee_email: "kid@example.com",
    status: "active",
    invited_at: "2026-12-01T10:00:00.000Z",
    expires_at: "2099-12-15T10:00:00.000Z",
    accepted_at: "2026-12-01T11:00:00.000Z",
    ended_at: null,
    last_read_at: "2026-12-08T18:22:00.000Z",
    ...overrides,
  };
}
