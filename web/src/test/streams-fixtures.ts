import type { ApiClient } from "../api/client";
import type {
  AiOptout,
  AuditEntry,
  PreviewStreamResponse,
  CreatedStreamShare,
  IncomingShare,
  SharedStream,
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
    membership_seq: 1,
    matched_by: "rule",
    confidence: null,
    stream_version: 1,
    ...overrides,
  };
}

export function makeMessagePage(ids: string[], nextCursor: string | null): StreamMessageList {
  return {
    messages: ids.map((id, index) => makeStreamMessage(id, { membership_seq: index + 1 })),
    next_cursor: nextCursor,
    limit: 50,
    order: "received_at",
  };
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

export function makeSharedStream(overrides: Partial<SharedStream> = {}): SharedStream {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Parent's bank",
    mode: "rules",
    version: 3,
    backfill_status: "completed",
    shared: true,
    owner: { display_name: "Alex Parent", email: "alex@example.com" },
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

export function makeIncomingShare(overrides: Partial<IncomingShare> = {}): IncomingShare {
  return {
    id: "66666666-6666-4666-8666-666666666666",
    stream_id: "11111111-1111-4111-8111-111111111111",
    stream_name: "Parent's bank",
    status: "pending",
    invited_at: "2026-12-09T07:00:00.000Z",
    expires_at: "2099-12-23T07:00:00.000Z",
    accepted_at: null,
    owner: { display_name: "Alex Parent", email: "alex@example.com" },
    ...overrides,
  };
}

/** A shared-stream page: only the reduced field set the contract allows. */
export function makeSharedMessagePage(ids: string[], nextCursor: string | null): StreamMessageList {
  return {
    messages: ids.map((id, index) => {
      const { id: mid, sender, body, received_at, direction } = makeStreamMessage(id);
      return { id: mid, sender, body, received_at, direction, membership_seq: index + 1 };
    }),
    next_cursor: nextCursor,
    limit: 50,
    order: "received_at",
  };
}

/** The uniform `POST /v1/streams/{id}/shares` 201 body: no `id`, always pending. */
export function makeCreatedShare(overrides: Partial<CreatedStreamShare> = {}): CreatedStreamShare {
  return {
    stream_id: "11111111-1111-4111-8111-111111111111",
    invitee_email: "kid@example.com",
    status: "pending",
    invited_at: "2026-12-09T07:00:00.000Z",
    expires_at: "2099-12-23T07:00:00.000Z",
    accepted_at: null,
    ended_at: null,
    last_read_at: null,
    ...overrides,
  };
}

export function makeAiOptout(overrides: Partial<AiOptout> = {}): AiOptout {
  return {
    id: "77777777-7777-4777-8777-777777777777",
    pattern: "Bank*",
    normalized: "bank*",
    created_at: "2026-12-08T09:00:00.000Z",
    ...overrides,
  };
}

export function makeAuditEntry(overrides: Partial<AuditEntry> = {}): AuditEntry {
  return {
    id: "88888888-8888-4888-8888-888888888888",
    occurred_at: "2026-12-09T12:00:00.000Z",
    actor_type: "owner_session",
    actor_id: "99999999-9999-4999-8999-999999999999",
    action: "token.create",
    stream_id: null,
    message_count: null,
    target_type: null,
    target_id: null,
    ip: "203.0.113.7",
    user_agent: "Mozilla/5.0 (test)",
    metadata: {},
    ...overrides,
  };
}
