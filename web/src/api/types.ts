export type ProblemCode =
  | "unauthorized"
  | "mfa_required"
  | "csrf_rejected"
  | "auth_misconfigured"
  | "invalid_request"
  | "not_found"
  | "service_unavailable"
  | "internal_error"
  | string;

export type ProblemFieldError = {
  /** Field path such as `rules_json[0].rules[1].pattern` or `name`. */
  path: string;
  message: string;
};

export type ProblemBody = {
  type?: string;
  title?: string;
  status?: number;
  detail?: string;
  instance?: string;
  code?: ProblemCode;
  retryable?: boolean;
  errors?: ProblemFieldError[];
};

export type Me = {
  id: string;
  email: string;
  mfa_enrolled: boolean;
  display_name: string | null;
  last_auth_method: string | null;
  auth_method: "session" | "bearer" | null;
};

export type PairingCodeResponse = {
  code: string;
  qr_payload: string;
  has_access_headers?: boolean;
  expires_at: string;
  ttl_seconds: number;
};

export type OwnerDevice = {
  id: string;
  name: string;
  status: "active" | "revoked";
  created_at: string;
  last_seen_at: string | null;
  revoked_at: string | null;
};

export type DeviceList = {
  devices: OwnerDevice[];
  next_cursor: string | null;
  limit: number;
};

export type OwnerMessage = {
  id: string;
  sender: string;
  body: string;
  received_at: string;
  device_id: string;
  sim_slot: number | null;
  direction: "inbound" | "outbound";
};

export type OwnerMessageList = {
  messages: OwnerMessage[];
  next_cursor: string | null;
  limit: number;
};

export type OwnerAccessToken = {
  id: string;
  name: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
};

export type OwnerAccessTokenCreated = OwnerAccessToken & {
  token: string;
  access_headers?: Record<string, string>;
};

export type OwnerAccessTokenList = {
  tokens: OwnerAccessToken[];
};

export type StreamMode = "rules" | "ai" | "hybrid";

export type StreamBackfillStatus = "pending" | "running" | "completed" | "failed";

export type SenderEqualsRule = { type: "sender_equals"; value: string };
export type SenderPrefixRule = { type: "sender_prefix"; value: string };
export type SenderRegexRule = { type: "sender_regex"; pattern: string };
export type BodyKeywordRule = {
  type: "body_keyword";
  match: "any" | "all";
  keywords: string[];
};
export type BodyRegexRule = { type: "body_regex"; pattern: string };
export type DeviceRule = { type: "device"; device_id: string };
export type SimSlotRule = { type: "sim_slot"; slot: number };
export type AndGroup = { type: "and"; rules: StreamRule[] };
export type OrGroup = { type: "or"; rules: StreamRule[] };

export type StreamRule =
  | SenderEqualsRule
  | SenderPrefixRule
  | SenderRegexRule
  | BodyKeywordRule
  | BodyRegexRule
  | DeviceRule
  | SimSlotRule
  | AndGroup
  | OrGroup;

export type Stream = {
  id: string;
  name: string;
  mode: StreamMode;
  rules_json: StreamRule[];
  ai_prompt: string | null;
  version: number;
  backfill_status: StreamBackfillStatus;
  created_at: string;
  updated_at: string;
  /** `false` for streams the caller owns (Phase 7); shared streams use `SharedStream`. */
  shared?: false;
};

/** Owner of a stream shared with the caller; at least one field is set. */
export type StreamOwnerRef = {
  display_name?: string | null;
  email?: string | null;
};

/** A stream shared with the caller: no rules or AI prompt are ever included. */
export type SharedStream = {
  id: string;
  name: string;
  mode: StreamMode;
  version: number;
  backfill_status: StreamBackfillStatus;
  shared: true;
  owner: StreamOwnerRef;
  created_at: string;
  updated_at: string;
};

/** What `GET /v1/streams` and `GET /v1/streams/{id}` return. */
export type AnyStream = Stream | SharedStream;

export type StreamList = {
  streams: AnyStream[];
  limit: number;
};

export type CreateStreamRequest = {
  name: string;
  mode: StreamMode;
  rules_json?: StreamRule[];
  ai_prompt?: string | null;
};

export type PatchStreamRequest = Partial<CreateStreamRequest>;

export type PreviewStreamRequest = {
  mode: StreamMode;
  rules_json?: StreamRule[];
  ai_prompt?: string | null;
  limit?: number;
};

export type PreviewMatch = {
  message_id: string;
  sender: string;
  received_at: string;
  body_snippet: string;
  matched_rule: { path: string; type: string } | null;
};

export type PreviewStreamResponse = {
  matches: PreviewMatch[];
  evaluated: number;
  matched: number;
  ai_evaluated: boolean;
  note: string | null;
  limit: number;
};

/** Device, SIM and match fields are present on owned-stream pages only. */
export type StreamMessage = {
  id: string;
  sender: string;
  body: string;
  received_at: string;
  direction: "inbound" | "outbound";
  membership_seq: number;
  device_id?: string;
  sim_slot?: number | null;
  matched_by?: "rule" | "ai";
  confidence?: number | null;
  stream_version?: number;
};

export type StreamMessageList = {
  messages: StreamMessage[];
  next_cursor: string | null;
  limit: number;
  order: "received_at" | "sequence";
};

export type ShareStatus = "pending" | "active" | "declined" | "revoked" | "expired";

export type StreamShare = {
  id: string;
  stream_id: string;
  invitee_email: string;
  status: ShareStatus;
  invited_at: string;
  expires_at: string;
  accepted_at: string | null;
  ended_at: string | null;
  last_read_at: string | null;
};

/** Uniform POST /shares 201 body — omits `id` (STH-70). */
export type CreatedStreamShare = Omit<StreamShare, "id" | "status"> & {
  status: "pending";
};

export type StreamShareList = {
  shares: StreamShare[];
};

export type CreateStreamShareRequest = {
  email: string;
};

export type IncomingShare = {
  id: string;
  stream_id: string;
  stream_name: string;
  status: ShareStatus;
  invited_at: string;
  expires_at: string;
  accepted_at: string | null;
  owner: StreamOwnerRef;
};

export type IncomingShareList = {
  shares: IncomingShare[];
};

/** A sender pattern the owner excluded from AI classification (`/v1/ai-optouts`). */
export type AiOptout = {
  id: string;
  /** What the owner typed; may end with `*` for a prefix match. */
  pattern: string;
  /** The server's match key (normalised; trailing `*` kept). */
  normalized: string;
  created_at: string;
};

/** The list is unpaginated: the server caps an owner at 100 opt-outs. */
export type AiOptoutList = {
  optouts: AiOptout[];
};

export type CreateAiOptoutRequest = {
  pattern: string;
};

export type AuditActorType = "owner_session" | "pat" | "device" | "grantee";
export type AuditTargetType = "owner_access_token" | "stream_share" | "device";

export type AuditEntry = {
  id: string;
  occurred_at: string;
  actor_type: AuditActorType;
  actor_id: string;
  /** Stable action string such as `token.create` or `share.invite`. */
  action: string;
  stream_id?: string | null;
  message_count?: number | null;
  target_type?: AuditTargetType | null;
  target_id?: string | null;
  /** `null` for rows not done by the viewing owner (for example grantee actions). */
  ip?: string | null;
  user_agent?: string | null;
  metadata: Record<string, unknown>;
};

export type AuditEntryList = {
  entries: AuditEntry[];
  /** Opaque keyset cursor; `null` when there are no further pages. */
  next_cursor: string | null;
};
