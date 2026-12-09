import type {
  IdentityRecord,
  MappedClaims,
  Session,
  User,
} from "../../../src/domain/auth/types.js";
import type { Clock } from "../../../src/ports/outbound/clock.js";
import type { IdGenerator } from "../../../src/ports/outbound/id-generator.js";
import type { IdentityRepository } from "../../../src/ports/outbound/identity-repository.js";
import type { JwtVerifier, VerifiedBearer } from "../../../src/ports/outbound/jwt-verifier.js";
import type {
  AuthorizationResult,
  AuthorizationStart,
  OidcProvider,
} from "../../../src/ports/outbound/oidc-provider.js";
import type {
  InsertSessionInput,
  SessionRepository,
} from "../../../src/ports/outbound/session-repository.js";
import type { TokenHasher } from "../../../src/ports/outbound/token-hasher.js";
import type {
  CreateUserInput,
  LinkIdentityAndUpdateInput,
  UpdateAuthProfileInput,
  UserByEmail,
  UserRepository,
} from "../../../src/ports/outbound/user-repository.js";
import type { DeviceAuthRepository } from "../../../src/ports/outbound/device-auth-repository.js";
import type { PairingCodeRepository } from "../../../src/ports/outbound/pairing-code-repository.js";
import type { ReplayCache } from "../../../src/ports/outbound/replay-cache.js";
import type { PairRateLimiter } from "../../../src/ports/outbound/pair-rate-limiter.js";
import type { QueuePublisher } from "../../../src/ports/outbound/queue-publisher.js";
import type { BodyCodec, BodyCodecContext } from "../../../src/ports/outbound/body-codec.js";
import type { IngestRateLimiter } from "../../../src/ports/outbound/ingest-rate-limiter.js";
import type {
  MessageInsert,
  MessageListInput,
  MessageRecord,
  MessageRepository,
  MessageUpsertRow,
} from "../../../src/ports/outbound/message-repository.js";
import type {
  AddStreamMembershipsInput,
  AddStreamMembershipsResult,
  InsertStreamInput,
  ListStreamMessagesInput,
  ListStreamMessagesResult,
  StreamMessageRecord,
  StreamRepository,
  UpdateStreamPatch,
} from "../../../src/ports/outbound/stream-repository.js";
import type {
  InsertStreamShareInput,
  InsertStreamShareResult,
  ListIncomingSharesInput,
  ShareRepository,
  SharedStreamPageInput,
  SharedStreamPageResult,
} from "../../../src/ports/outbound/share-repository.js";
import {
  MAX_PENDING_SHARES_PER_OWNER,
  MAX_SHARES_PER_STREAM,
  ShareError,
} from "../../../src/domain/share/index.js";
import { MAX_AI_OPTOUTS_PER_OWNER } from "../../../src/domain/ai/index.js";
import type { SenderAiOptout } from "../../../src/domain/ai/types.js";
import type {
  DeleteSenderAiOptoutAudit,
  DeleteSenderAiOptoutResult,
  InsertSenderAiOptoutInput,
  InsertSenderAiOptoutResult,
  SenderAiOptoutRepository,
} from "../../../src/ports/outbound/sender-ai-optout-repository.js";
import type {
  AppendAuditInput,
  AuditEntryRecord,
  AuditRepository,
  ExportAuditEntriesInput,
  ListAuditEntriesInput,
} from "../../../src/ports/outbound/audit-repository.js";
import type {
  IncomingShare,
  SharedStreamListEntry,
  SharedStreamMessage,
  StreamShare,
} from "../../../src/domain/share/types.js";
import type {
  InsertUserKeyInput,
  UserKeyRecord,
  UserKeyRepository,
} from "../../../src/ports/outbound/user-key-repository.js";
import type {
  DeviceAuthRecord,
  DeviceInfo,
  DeviceListItem,
  DeviceMe,
  PairedDevice,
  PairingCodeRecord,
  RateLimitDecision,
} from "../../../src/domain/device/types.js";
import type { Stream } from "../../../src/domain/stream/types.js";
import { evaluateMfa, extractMfaClaims, mapClaims } from "../../../src/domain/auth/index.js";
import type { MfaPolicy } from "../../../src/domain/auth/types.js";
import { InfrastructureError } from "../../../src/domain/errors.js";

/** When set, the next port call throws InfrastructureError (fault injection). */
export type FaultSwitch = { throwInfra: boolean };

function maybeFault(fault: FaultSwitch | undefined, label: string): void {
  if (fault?.throwInfra) {
    throw new InfrastructureError(label);
  }
}

export class MemoryClock implements Clock {
  constructor(private current: Date = new Date("2026-01-01T00:00:00.000Z")) {}
  now(): Date {
    return new Date(this.current);
  }
  advanceMs(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

export class MemoryIdGenerator implements IdGenerator {
  private n = 0;
  uuid(): string {
    this.n += 1;
    return `00000000-0000-4000-8000-${String(this.n).padStart(12, "0")}`;
  }
  randomToken(bytes = 32): string {
    this.n += 1;
    return `tok-${bytes}-${this.n}`;
  }
}

export class MemoryTokenHasher implements TokenHasher {
  hash(value: string): string {
    return `hash(${value})`;
  }
  safeEqual(a: string, b: string): boolean {
    return a === b;
  }
}

export class MemorySessionRepository implements SessionRepository {
  readonly byHash = new Map<string, Session>();
  fault: FaultSwitch = { throwInfra: false };

  async insert(input: InsertSessionInput): Promise<void> {
    maybeFault(this.fault, "memory session insert failed");
    this.byHash.set(input.sessionIdHash, {
      sessionRowId: `row-${this.byHash.size + 1}`,
      ownerId: input.ownerId,
      csrfTokenHash: input.csrfTokenHash,
      expiresAt: input.expiresAt,
      revokedAt: null,
    });
  }

  async lookupBySessionIdHash(sessionIdHash: string): Promise<Session | null> {
    maybeFault(this.fault, "memory session lookup failed");
    return this.byHash.get(sessionIdHash) ?? null;
  }

  async revokeBySessionIdHash(ownerId: string, sessionIdHash: string): Promise<void> {
    maybeFault(this.fault, "memory session revoke failed");
    const session = this.byHash.get(sessionIdHash);
    if (session && session.ownerId === ownerId && !session.revokedAt) {
      session.revokedAt = new Date();
    }
  }

  readonly touched: string[] = [];
  async touch(_ownerId: string, sessionRowId: string): Promise<void> {
    maybeFault(this.fault, "memory session touch failed");
    this.touched.push(sessionRowId);
  }
}

export class MemoryIdentityRepository implements IdentityRepository {
  readonly rows: Array<IdentityRecord & { issuer: string; sub: string }> = [];
  fault: FaultSwitch = { throwInfra: false };

  async findByIssuerSub(issuer: string, sub: string): Promise<IdentityRecord | null> {
    maybeFault(this.fault, "memory identity lookup failed");
    return this.rows.find((r) => r.issuer === issuer && r.sub === sub) ?? null;
  }

  async link(ownerId: string, issuer: string, sub: string): Promise<void> {
    maybeFault(this.fault, "memory identity link failed");
    this.rows.push({
      identityId: `id-${this.rows.length + 1}`,
      ownerId,
      issuer,
      sub,
      email: "",
      mfaEnrolled: false,
      displayName: null,
    });
  }
}

export class MemoryUserRepository implements UserRepository {
  readonly users = new Map<string, User>();
  fault: FaultSwitch = { throwInfra: false };

  constructor(private readonly identities?: MemoryIdentityRepository) {}

  async findById(_ownerId: string, userId: string): Promise<User | null> {
    maybeFault(this.fault, "memory user findById failed");
    return this.users.get(userId) ?? null;
  }

  async findByEmail(email: string): Promise<UserByEmail | null> {
    maybeFault(this.fault, "memory user findByEmail failed");
    const needle = email.trim().toLowerCase();
    for (const user of this.users.values()) {
      if (user.email.trim().toLowerCase() === needle) {
        return { ownerId: user.id, email: user.email, mfaEnrolled: user.mfaEnrolled };
      }
    }
    return null;
  }

  async create(input: CreateUserInput): Promise<void> {
    maybeFault(this.fault, "memory user create failed");
    this.users.set(input.ownerId, {
      id: input.ownerId,
      email: input.email,
      mfaEnrolled: input.mfaEnrolled,
      displayName: input.displayName,
      lastAuthMethod: input.lastAuthMethod,
    });
    if (input.identity && this.identities) {
      await this.identities.link(input.ownerId, input.identity.issuer, input.identity.sub);
      const row = this.identities.rows.at(-1);
      if (row) {
        row.email = input.email;
        row.mfaEnrolled = input.mfaEnrolled;
        row.displayName = input.displayName;
      }
    }
  }

  async updateAuthProfile(input: UpdateAuthProfileInput): Promise<void> {
    maybeFault(this.fault, "memory user updateAuthProfile failed");
    const user = this.users.get(input.ownerId);
    if (!user) return;
    user.mfaEnrolled = input.mfaEnrolled;
    user.lastAuthMethod = input.lastAuthMethod;
    if (input.displayName) user.displayName = input.displayName;
    if (input.email !== undefined) user.email = input.email;
  }

  async linkIdentityAndUpdate(input: LinkIdentityAndUpdateInput): Promise<void> {
    maybeFault(this.fault, "memory user linkIdentityAndUpdate failed");
    if (this.identities) {
      await this.identities.link(input.ownerId, input.issuer, input.sub);
    }
    await this.updateAuthProfile({
      ownerId: input.ownerId,
      mfaEnrolled: input.mfaEnrolled,
      lastAuthMethod: input.lastAuthMethod,
      displayName: input.displayName,
    });
  }

  async deleteById(ownerId: string): Promise<boolean> {
    maybeFault(this.fault, "memory user delete failed");
    return this.users.delete(ownerId);
  }
}

export class StubOidcProvider implements OidcProvider {
  failFinish: Error | null = null;
  nextResult: AuthorizationResult | null = null;
  claimMapping = { email: "email", name: "name" };
  mfaPolicy: MfaPolicy = { requireMfa: true, claimsMissing: "deny" };

  async startAuthorization(): Promise<AuthorizationStart> {
    return { redirectUrl: "https://idp.example/authorize", sealedState: "sealed" };
  }

  async finishAuthorization(_callbackUrl: URL, _sealedState: string): Promise<AuthorizationResult> {
    if (this.failFinish) throw this.failFinish;
    if (this.nextResult) return this.nextResult;
    const raw = {
      sub: "sub-1",
      email: "a@example.com",
      name: "Ada",
      amr: ["pwd", "otp"],
      iss: "https://idp.example",
    };
    return {
      claims: mapClaims(raw, this.claimMapping),
      mfa: evaluateMfa(extractMfaClaims(raw), this.mfaPolicy),
      issuer: "https://idp.example",
    };
  }

  setClaims(raw: Record<string, unknown>, issuer = "https://idp.example"): void {
    this.nextResult = {
      claims: mapClaims(raw, this.claimMapping),
      mfa: evaluateMfa(extractMfaClaims(raw), this.mfaPolicy),
      issuer,
    };
  }
}

export class StubJwtVerifier implements JwtVerifier {
  fail: Error | null = null;
  next: VerifiedBearer | null = null;

  async verify(_token: string): Promise<VerifiedBearer> {
    if (this.fail) throw this.fail;
    if (!this.next) throw new Error("no token stub");
    return this.next;
  }
}

export function mapped(
  partial: Partial<MappedClaims> & { sub: string; email: string },
): MappedClaims {
  return {
    name: null,
    amr: null,
    acr: null,
    raw: {},
    ...partial,
  };
}

type MemoryDeviceRow = DeviceAuthRecord & {
  name: string;
  createdAt: Date;
  lastSeenAt: Date | null;
};

export class MemoryDeviceAuthRepository implements DeviceAuthRepository {
  readonly byId = new Map<string, MemoryDeviceRow>();
  fault: FaultSwitch = { throwInfra: false };

  async lookupForAuth(deviceId: string): Promise<DeviceAuthRecord | null> {
    maybeFault(this.fault, "memory device lookup failed");
    const row = this.byId.get(deviceId);
    if (!row) return null;
    return {
      deviceId: row.deviceId,
      ownerId: row.ownerId,
      status: row.status,
      publicKey: row.publicKey,
      credentialRevokedAt: row.credentialRevokedAt,
    };
  }

  async pairWithBurnedCode(input: {
    ownerId: string;
    pairingCodeId: string;
    displayName: string;
    publicKey: string;
    deviceInfo: DeviceInfo;
    clientIp: string;
  }): Promise<PairedDevice | null> {
    maybeFault(this.fault, "memory device pair failed");
    if (input.pairingCodeId === "lost-race") return null;
    const id = `dev-${this.byId.size + 1}`;
    const now = new Date();
    this.byId.set(id, {
      deviceId: id,
      ownerId: input.ownerId,
      status: "active",
      publicKey: input.publicKey,
      credentialRevokedAt: null,
      name: input.displayName,
      createdAt: now,
      lastSeenAt: now,
    });
    return {
      deviceId: id,
      name: input.displayName,
      status: "active",
      pairedAt: now.toISOString(),
    };
  }

  async findMe(ownerId: string, deviceId: string): Promise<DeviceMe | null> {
    maybeFault(this.fault, "memory device me failed");
    const row = this.byId.get(deviceId);
    if (!row || row.ownerId !== ownerId) return null;
    return {
      deviceId: row.deviceId,
      name: row.name,
      status: row.status,
      pairedAt: row.createdAt.toISOString(),
      lastSeenAt: (row.lastSeenAt ?? new Date()).toISOString(),
      revokedAt: row.credentialRevokedAt?.toISOString() ?? null,
    };
  }

  async list(input: {
    ownerId: string;
    limit: number;
    cursor?: { t: number; id: string };
  }): Promise<DeviceListItem[]> {
    maybeFault(this.fault, "memory device list failed");
    let rows = [...this.byId.values()]
      .filter((r) => r.ownerId === input.ownerId)
      .sort((a, b) => {
        const t = b.createdAt.getTime() - a.createdAt.getTime();
        if (t !== 0) return t;
        return b.deviceId < a.deviceId ? -1 : b.deviceId > a.deviceId ? 1 : 0;
      });

    if (input.cursor) {
      rows = rows.filter((r) => {
        const us = r.createdAt.getTime() * 1000;
        if (us < input.cursor!.t) return true;
        if (us > input.cursor!.t) return false;
        return r.deviceId < input.cursor!.id;
      });
    }

    return rows.slice(0, input.limit).map((r) => ({
      id: r.deviceId,
      name: r.name,
      status: r.status,
      createdAt: r.createdAt,
      createdAtUs: r.createdAt.getTime() * 1000,
      lastSeenAt: r.lastSeenAt,
      revokedAt: r.credentialRevokedAt,
    }));
  }

  async rename(ownerId: string, deviceId: string, name: string): Promise<DeviceListItem | null> {
    maybeFault(this.fault, "memory device rename failed");
    const row = this.byId.get(deviceId);
    if (!row || row.ownerId !== ownerId) return null;
    row.name = name;
    return {
      id: row.deviceId,
      name: row.name,
      status: row.status,
      createdAt: row.createdAt,
      createdAtUs: row.createdAt.getTime() * 1000,
      lastSeenAt: row.lastSeenAt,
      revokedAt: row.credentialRevokedAt,
    };
  }

  async revoke(ownerId: string, deviceId: string, _clientIp: string): Promise<"ok" | "missing"> {
    maybeFault(this.fault, "memory device revoke failed");
    const row = this.byId.get(deviceId);
    if (!row || row.ownerId !== ownerId) return "missing";
    row.status = "revoked";
    row.credentialRevokedAt = new Date();
    return "ok";
  }

  /** Test helper: seed a device row. */
  seed(row: MemoryDeviceRow): void {
    this.byId.set(row.deviceId, row);
  }
}

export class MemoryPairingCodeRepository implements PairingCodeRepository {
  readonly byHash = new Map<string, PairingCodeRecord>();
  fault: FaultSwitch = { throwInfra: false };

  async lookupByHash(codeHash: string): Promise<PairingCodeRecord | null> {
    maybeFault(this.fault, "memory pairing lookup failed");
    return this.byHash.get(codeHash) ?? null;
  }

  async insert(input: {
    ownerId: string;
    codeHash: string;
    ttlSeconds: number;
  }): Promise<{ id: string; expiresAt: Date }> {
    maybeFault(this.fault, "memory pairing insert failed");
    const id = `pc-${this.byHash.size + 1}`;
    const expiresAt = new Date(Date.now() + input.ttlSeconds * 1000);
    this.byHash.set(input.codeHash, {
      pairingCodeId: id,
      ownerId: input.ownerId,
      expiresAt,
    });
    return { id, expiresAt };
  }

  async burn(_ownerId: string, pairingCodeId: string): Promise<boolean> {
    maybeFault(this.fault, "memory pairing burn failed");
    for (const [hash, row] of this.byHash) {
      if (row.pairingCodeId === pairingCodeId) {
        this.byHash.delete(hash);
        return true;
      }
    }
    return false;
  }
}

export class MemoryReplayCache implements ReplayCache {
  readonly seen = new Set<string>();
  fault: FaultSwitch = { throwInfra: false };

  async claimNonceAndSignature(
    identity: string,
    nonce: string,
    signature: string,
    _ttlSeconds?: number,
  ): Promise<"ok" | "replay"> {
    maybeFault(this.fault, "memory replay claim failed");
    const key = `${identity}:${nonce}:${signature}`;
    if (this.seen.has(key)) return "replay";
    this.seen.add(key);
    return "ok";
  }
}

export class MemoryPairRateLimiter implements PairRateLimiter {
  fault: FaultSwitch = { throwInfra: false };
  allow = true;

  async checkIpAllowed(_ip: string): Promise<RateLimitDecision> {
    maybeFault(this.fault, "memory rate limit ip failed");
    return {
      allowed: this.allow,
      limit: 10,
      remaining: this.allow ? 9 : 0,
      resetSec: 60,
      retryAfterSec: this.allow ? 0 : 60,
    };
  }

  async checkGlobalInvalidAllowed(): Promise<RateLimitDecision> {
    maybeFault(this.fault, "memory rate limit global failed");
    return {
      allowed: this.allow,
      limit: 120,
      remaining: this.allow ? 119 : 0,
      resetSec: 60,
      retryAfterSec: this.allow ? 0 : 60,
    };
  }

  async noteInvalidCode(_ip: string): Promise<void> {
    maybeFault(this.fault, "memory note invalid failed");
  }
}

export class MemoryQueuePublisher implements QueuePublisher {
  fault: FaultSwitch = { throwInfra: false };
  published: unknown[] = [];

  async publishInTx(
    _tx: unknown,
    event: { type: string; owner_id: string; [key: string]: unknown },
    _options?: { singletonKey?: string; startAfter?: number },
  ): Promise<string | null> {
    maybeFault(this.fault, "memory queue publish failed");
    this.published.push(event);
    return `job-${this.published.length}`;
  }
}

export class MemoryBodyCodec implements BodyCodec {
  async encode(_ctx: BodyCodecContext, plaintext: string): Promise<Uint8Array> {
    return Buffer.from(plaintext, "utf8");
  }

  async decode(_ctx: BodyCodecContext, ciphertext: Uint8Array): Promise<string> {
    return Buffer.from(ciphertext).toString("utf8");
  }
}

export class MemoryUserKeyRepository implements UserKeyRepository {
  fault: FaultSwitch = { throwInfra: false };
  readonly rows = new Map<string, UserKeyRecord>();

  private key(ownerId: string, dekVersion: number): string {
    return `${ownerId}:${dekVersion}`;
  }

  async getOrCreateLatest(
    ownerId: string,
    create: () => Promise<Omit<InsertUserKeyInput, "ownerId" | "dekVersion">>,
  ): Promise<UserKeyRecord> {
    maybeFault(this.fault, "memory user key get-or-create failed");
    const existing = [...this.rows.values()]
      .filter((r) => r.ownerId === ownerId)
      .sort((a, b) => b.dekVersion - a.dekVersion);
    if (existing[0]) return existing[0];

    const material = await create();
    const record: UserKeyRecord = {
      ownerId,
      wrappedDek: material.wrappedDek,
      kekId: material.kekId,
      dekVersion: 1,
      createdAt: new Date(),
    };
    const k = this.key(ownerId, 1);
    if (!this.rows.has(k)) {
      this.rows.set(k, record);
    }
    return this.rows.get(k)!;
  }

  async getByVersion(ownerId: string, dekVersion: number): Promise<UserKeyRecord | null> {
    maybeFault(this.fault, "memory user key lookup failed");
    return this.rows.get(this.key(ownerId, dekVersion)) ?? null;
  }

  async listForOwner(ownerId: string): Promise<UserKeyRecord[]> {
    maybeFault(this.fault, "memory user key list failed");
    return [...this.rows.values()]
      .filter((r) => r.ownerId === ownerId)
      .sort((a, b) => a.dekVersion - b.dekVersion);
  }

  async insertVersion(input: InsertUserKeyInput): Promise<UserKeyRecord> {
    maybeFault(this.fault, "memory user key insert failed");
    const record: UserKeyRecord = {
      ownerId: input.ownerId,
      wrappedDek: input.wrappedDek,
      kekId: input.kekId,
      dekVersion: input.dekVersion,
      createdAt: new Date(),
    };
    this.rows.set(this.key(input.ownerId, input.dekVersion), record);
    return record;
  }

  async updateWrapped(
    ownerId: string,
    dekVersion: number,
    wrappedDek: Uint8Array,
    kekId: string,
  ): Promise<void> {
    maybeFault(this.fault, "memory user key rewrap failed");
    const row = this.rows.get(this.key(ownerId, dekVersion));
    if (!row) throw new InfrastructureError("memory user key missing");
    row.wrappedDek = wrappedDek;
    row.kekId = kekId;
  }

  async deleteAllForOwner(ownerId: string): Promise<number> {
    maybeFault(this.fault, "memory user key delete failed");
    let n = 0;
    for (const k of [...this.rows.keys()]) {
      if (k.startsWith(`${ownerId}:`)) {
        this.rows.delete(k);
        n += 1;
      }
    }
    return n;
  }
}

export class MemoryIngestRateLimiter implements IngestRateLimiter {
  fault: FaultSwitch = { throwInfra: false };
  allow = true;
  requestHits = 0;
  messageHits = 0;

  async checkRequestAllowed(_deviceId: string): Promise<RateLimitDecision> {
    maybeFault(this.fault, "memory ingest request rate limit failed");
    this.requestHits += 1;
    return {
      allowed: this.allow,
      limit: 60,
      remaining: this.allow ? 59 : 0,
      resetSec: 60,
      retryAfterSec: this.allow ? 0 : 60,
    };
  }

  async checkMessageVolumeAllowed(
    _deviceId: string,
    messageCount: number,
  ): Promise<RateLimitDecision> {
    maybeFault(this.fault, "memory ingest message rate limit failed");
    this.messageHits += messageCount;
    return {
      allowed: this.allow,
      limit: 10_000,
      remaining: this.allow ? 10_000 - messageCount : 0,
      resetSec: 3600,
      retryAfterSec: this.allow ? 0 : 3600,
    };
  }
}

export class MemoryMessageRepository implements MessageRepository {
  fault: FaultSwitch = { throwInfra: false };
  readonly rows = new Map<
    string,
    { id: string; ownerId: string; deviceId: string; message: MessageInsert }
  >();
  published: Array<{ ownerId: string; deviceId: string; messageId: string }> = [];
  lastSeenUpdates: string[] = [];
  private n = 0;

  async upsertBatch(input: {
    ownerId: string;
    deviceId: string;
    messages: MessageInsert[];
  }): Promise<MessageUpsertRow[]> {
    maybeFault(this.fault, "memory message upsert failed");
    const results: MessageUpsertRow[] = [];
    for (const msg of input.messages) {
      const key = `${input.deviceId}:${msg.deviceMsgId}`;
      const existing = this.rows.get(key);
      if (existing) {
        results.push({ deviceMsgId: msg.deviceMsgId, status: "duplicate", id: existing.id });
        continue;
      }
      this.n += 1;
      const id = `00000000-0000-4000-8000-${String(this.n).padStart(12, "0")}`;
      this.rows.set(key, { id, ownerId: input.ownerId, deviceId: input.deviceId, message: msg });
      this.published.push({
        ownerId: input.ownerId,
        deviceId: input.deviceId,
        messageId: id,
      });
      results.push({ deviceMsgId: msg.deviceMsgId, status: "accepted", id });
    }
    this.lastSeenUpdates.push(input.deviceId);
    return results;
  }

  async listRecent(ownerId: string, limit: number): Promise<MessageRecord[]> {
    maybeFault(this.fault, "memory message list recent failed");
    return this.list({ ownerId, limit });
  }

  async list(input: MessageListInput): Promise<MessageRecord[]> {
    maybeFault(this.fault, "memory message list failed");
    let rows = [...this.rows.values()]
      .filter((r) => r.ownerId === input.ownerId)
      .map((r): MessageRecord => ({
        id: r.id,
        ownerId: r.ownerId,
        deviceId: r.deviceId,
        deviceMsgId: r.message.deviceMsgId,
        sender: r.message.sender,
        bodyCiphertext: r.message.bodyCiphertext,
        receivedAt: r.message.receivedAt,
        receivedAtUs: r.message.receivedAt.getTime() * 1000,
        simSlot: r.message.simSlot,
        direction: r.message.direction,
      }));

    if (input.filters?.deviceId) {
      rows = rows.filter((r) => r.deviceId === input.filters!.deviceId);
    }
    if (input.filters?.sender) {
      rows = rows.filter((r) => r.sender === input.filters!.sender);
    }
    if (input.filters?.receivedAfter) {
      const t = input.filters.receivedAfter.getTime();
      rows = rows.filter((r) => r.receivedAt.getTime() >= t);
    }
    if (input.filters?.receivedBefore) {
      const t = input.filters.receivedBefore.getTime();
      rows = rows.filter((r) => r.receivedAt.getTime() <= t);
    }

    rows.sort((a, b) => {
      const t = b.receivedAt.getTime() - a.receivedAt.getTime();
      if (t !== 0) return t;
      return b.id < a.id ? -1 : b.id > a.id ? 1 : 0;
    });

    if (input.cursor) {
      rows = rows.filter((r) => {
        if (r.receivedAtUs < input.cursor!.t) return true;
        if (r.receivedAtUs > input.cursor!.t) return false;
        return r.id < input.cursor!.id;
      });
    }

    return rows.slice(0, input.limit);
  }

  async findById(ownerId: string, messageId: string): Promise<MessageRecord | null> {
    maybeFault(this.fault, "memory message find failed");
    for (const r of this.rows.values()) {
      if (r.ownerId === ownerId && r.id === messageId) {
        return {
          id: r.id,
          ownerId: r.ownerId,
          deviceId: r.deviceId,
          deviceMsgId: r.message.deviceMsgId,
          sender: r.message.sender,
          bodyCiphertext: r.message.bodyCiphertext,
          receivedAt: r.message.receivedAt,
          receivedAtUs: r.message.receivedAt.getTime() * 1000,
          simSlot: r.message.simSlot,
          direction: r.message.direction,
        };
      }
    }
    return null;
  }

  async delete(ownerId: string, messageId: string): Promise<boolean> {
    maybeFault(this.fault, "memory message delete failed");
    for (const [key, r] of this.rows) {
      if (r.ownerId === ownerId && r.id === messageId) {
        this.rows.delete(key);
        return true;
      }
    }
    return false;
  }

  async listCiphertextBatch(
    ownerId: string,
    opts: { limit: number; afterId?: string },
  ): Promise<MessageRecord[]> {
    maybeFault(this.fault, "memory message ciphertext batch failed");
    return [...this.rows.values()]
      .filter((r) => r.ownerId === ownerId)
      .filter((r) => (opts.afterId ? r.id > opts.afterId : true))
      .map((r): MessageRecord => ({
        id: r.id,
        ownerId: r.ownerId,
        deviceId: r.deviceId,
        deviceMsgId: r.message.deviceMsgId,
        sender: r.message.sender,
        bodyCiphertext: r.message.bodyCiphertext,
        receivedAt: r.message.receivedAt,
        receivedAtUs: r.message.receivedAt.getTime() * 1000,
        simSlot: r.message.simSlot,
        direction: r.message.direction,
      }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, opts.limit);
  }

  async updateCiphertext(
    ownerId: string,
    messageId: string,
    bodyCiphertext: Uint8Array,
  ): Promise<boolean> {
    maybeFault(this.fault, "memory message ciphertext update failed");
    for (const row of this.rows.values()) {
      if (row.ownerId === ownerId && row.id === messageId) {
        row.message.bodyCiphertext = bodyCiphertext;
        return true;
      }
    }
    return false;
  }

  /** Test helper: seed a message without going through upsertBatch. */
  seed(record: Omit<MessageRecord, "receivedAtUs"> & { receivedAtUs?: number }): void {
    const deviceMsgId = record.deviceMsgId || `seed-${record.id}`;
    this.rows.set(`${record.deviceId}:${deviceMsgId}`, {
      id: record.id,
      ownerId: record.ownerId,
      deviceId: record.deviceId,
      message: {
        deviceMsgId,
        sender: record.sender,
        bodyCiphertext: record.bodyCiphertext,
        receivedAt: record.receivedAt,
        simSlot: record.simSlot,
        direction: record.direction,
      },
    });
  }
}

export class MemoryStreamRepository implements StreamRepository {
  fault: FaultSwitch = { throwInfra: false };
  readonly byId = new Map<string, Stream>();
  /** streamId → membership rows (test seeding for listMessages). */
  readonly memberships = new Map<string, StreamMessageRecord[]>();
  /** streamId → last allocated membership_seq (mirrors streams.last_membership_seq). */
  readonly seqCounters = new Map<string, number>();
  published: Array<{
    type: "stream.reclassify";
    owner_id: string;
    stream_id: string;
    version: number;
  }> = [];
  private n = 0;

  async insert(input: InsertStreamInput): Promise<Stream> {
    maybeFault(this.fault, "memory stream insert failed");
    this.n += 1;
    const now = new Date();
    const stream: Stream = {
      id: `00000000-0000-4000-8000-${String(this.n).padStart(12, "0")}`,
      ownerId: input.ownerId,
      name: input.name,
      mode: input.mode,
      rulesJson: input.rulesJson,
      aiPrompt: input.aiPrompt,
      version: 1,
      backfillStatus: "pending",
      createdAt: now,
      updatedAt: now,
    };
    this.byId.set(stream.id, stream);
    return stream;
  }

  async list(ownerId: string, limit: number): Promise<Stream[]> {
    maybeFault(this.fault, "memory stream list failed");
    return [...this.byId.values()]
      .filter((s) => s.ownerId === ownerId)
      .sort((a, b) => {
        const byCreated = b.createdAt.getTime() - a.createdAt.getTime();
        if (byCreated !== 0) return byCreated;
        return b.id < a.id ? -1 : b.id > a.id ? 1 : 0;
      })
      .slice(0, limit);
  }

  async listAll(ownerId: string): Promise<Stream[]> {
    maybeFault(this.fault, "memory stream list-all failed");
    return [...this.byId.values()]
      .filter((s) => s.ownerId === ownerId)
      .sort((a, b) => {
        const byCreated = b.createdAt.getTime() - a.createdAt.getTime();
        if (byCreated !== 0) return byCreated;
        return b.id < a.id ? -1 : b.id > a.id ? 1 : 0;
      });
  }

  async findById(ownerId: string, streamId: string): Promise<Stream | null> {
    maybeFault(this.fault, "memory stream lookup failed");
    const stream = this.byId.get(streamId);
    if (!stream || stream.ownerId !== ownerId) return null;
    return stream;
  }

  async update(input: {
    ownerId: string;
    streamId: string;
    patch: UpdateStreamPatch;
  }): Promise<Stream | null> {
    maybeFault(this.fault, "memory stream update failed");
    const current = await this.findById(input.ownerId, input.streamId);
    if (!current) return null;

    const nextName = input.patch.name ?? current.name;
    const nextMode = input.patch.mode ?? current.mode;
    const nextRules =
      input.patch.rulesJson !== undefined ? input.patch.rulesJson : current.rulesJson;
    const nextPrompt = input.patch.aiPrompt !== undefined ? input.patch.aiPrompt : current.aiPrompt;
    const definitionChanged =
      nextMode !== current.mode ||
      JSON.stringify(nextRules) !== JSON.stringify(current.rulesJson) ||
      nextPrompt !== current.aiPrompt;

    const updated: Stream = {
      ...current,
      name: nextName,
      mode: nextMode,
      rulesJson: nextRules,
      aiPrompt: nextPrompt,
      version: definitionChanged ? current.version + 1 : current.version,
      backfillStatus: definitionChanged ? "pending" : current.backfillStatus,
      updatedAt: new Date(),
    };
    this.byId.set(updated.id, updated);
    if (definitionChanged) {
      this.published.push({
        type: "stream.reclassify",
        owner_id: input.ownerId,
        stream_id: updated.id,
        version: updated.version,
      });
    }
    return updated;
  }

  async delete(ownerId: string, streamId: string): Promise<boolean> {
    maybeFault(this.fault, "memory stream delete failed");
    const current = await this.findById(ownerId, streamId);
    if (!current) return false;
    this.byId.delete(streamId);
    this.memberships.delete(streamId);
    return true;
  }

  async listMessages(input: ListStreamMessagesInput): Promise<ListStreamMessagesResult> {
    maybeFault(this.fault, "memory stream messages list failed");
    const stream = await this.findById(input.ownerId, input.streamId);
    if (!stream) return { messages: null };

    let rows = [...(this.memberships.get(input.streamId) ?? [])];
    if (input.order === "sequence") {
      rows.sort((a, b) => a.membershipSeq - b.membershipSeq);
      if (input.afterSeq !== undefined) {
        rows = rows.filter((r) => r.membershipSeq > input.afterSeq!);
      }
      return { messages: rows.slice(0, input.limit) };
    }

    rows.sort((a, b) => {
      const t = b.receivedAtUs - a.receivedAtUs;
      if (t !== 0) return t;
      return b.id < a.id ? -1 : b.id > a.id ? 1 : 0;
    });
    if (input.cursor) {
      rows = rows.filter((r) => {
        if (r.receivedAtUs < input.cursor!.t) return true;
        if (r.receivedAtUs > input.cursor!.t) return false;
        return r.id < input.cursor!.id;
      });
    }
    return { messages: rows.slice(0, input.limit) };
  }

  async addMemberships(
    input: AddStreamMembershipsInput,
  ): Promise<AddStreamMembershipsResult | null> {
    maybeFault(this.fault, "memory stream membership insert failed");
    const stream = await this.findById(input.ownerId, input.streamId);
    if (!stream) return null;
    if (input.items.length === 0) return { inserted: [] };

    const list = this.memberships.get(input.streamId) ?? [];
    const inserted: AddStreamMembershipsResult["inserted"] = [];
    for (const item of input.items) {
      if (list.some((r) => r.id === item.messageId)) {
        // Mirrors ON CONFLICT (stream_id, message_id) DO NOTHING.
        continue;
      }
      const counter = this.seqCounters.get(input.streamId) ?? 0;
      const membershipSeq = counter + 1;
      this.seqCounters.set(input.streamId, membershipSeq);
      list.push({
        id: item.messageId,
        sender: "",
        bodyCiphertext: new Uint8Array(),
        receivedAt: new Date(0),
        receivedAtUs: 0,
        deviceId: "00000000-0000-4000-8000-000000000000",
        deviceMsgId: "mem",
        simSlot: null,
        direction: "inbound",
        matchedBy: item.matchedBy,
        confidence: item.confidence,
        streamVersion: item.streamVersion,
        membershipSeq,
      });
      inserted.push({
        messageId: item.messageId,
        membershipSeq,
        matchedBy: item.matchedBy,
        confidence: item.confidence,
        streamVersion: item.streamVersion,
      });
    }
    this.memberships.set(input.streamId, list);
    return { inserted };
  }

  async removeMembership(input: {
    ownerId: string;
    streamId: string;
    messageId: string;
  }): Promise<boolean> {
    maybeFault(this.fault, "memory stream membership delete failed");
    const stream = await this.findById(input.ownerId, input.streamId);
    if (!stream) return false;
    const list = this.memberships.get(input.streamId) ?? [];
    const next = list.filter((r) => r.id !== input.messageId);
    if (next.length === list.length) return false;
    this.memberships.set(input.streamId, next);
    return true;
  }

  seedMembership(
    streamId: string,
    row: Omit<StreamMessageRecord, "receivedAtUs" | "membershipSeq"> & {
      receivedAtUs?: number;
      membershipSeq?: number;
    },
  ): void {
    const list = this.memberships.get(streamId) ?? [];
    const membershipSeq = row.membershipSeq ?? (this.seqCounters.get(streamId) ?? 0) + 1;
    this.seqCounters.set(streamId, Math.max(this.seqCounters.get(streamId) ?? 0, membershipSeq));
    list.push({
      ...row,
      membershipSeq,
      receivedAtUs: row.receivedAtUs ?? row.receivedAt.getTime() * 1000,
    });
    this.memberships.set(streamId, list);
  }
}

export class MemoryShareRepository implements ShareRepository {
  fault: FaultSwitch = { throwInfra: false };
  readonly shares = new Map<string, StreamShare>();
  /** streamId → owner display metadata for incoming/shared list. */
  readonly streamMeta = new Map<
    string,
    {
      name: string;
      ownerDisplayName: string | null;
      ownerEmail: string;
      mode?: "rules" | "ai" | "hybrid";
      version?: number;
      backfillStatus?: "pending" | "running" | "completed" | "failed";
      createdAt?: Date;
      updatedAt?: Date;
    }
  >();
  /** streamId → shared message rows (ciphertext already owner-scoped). */
  readonly messages = new Map<string, SharedStreamMessage[]>();
  readonly auditReads: Array<{
    ownerId: string;
    viewerId: string;
    streamId: string;
    messageCount: number;
  }> = [];
  /** Audits written by respond/leave (mirrors SECURITY DEFINER audit inserts). */
  readonly transitionAudits: Array<{
    ownerId: string;
    actorId: string;
    action: "share.accept" | "share.decline" | "share.leave";
    streamId: string;
    ip: string | null;
  }> = [];
  /** Audits written by insert when `inviteAudit` is set (same "txn" as the share row). */
  readonly inviteAudits: Array<{
    ownerId: string;
    actorId: string;
    action: "share.invite";
    streamId: string;
    ip: string | null;
  }> = [];
  /** When set, the next respond/leave throws after mutating (tests roll back manually). */
  faultAfterTransition = false;
  /** When set, the next invite audit write fails and the share insert is rolled back. */
  faultInviteAudit = false;
  private n = 0;

  seedStreamMeta(
    streamId: string,
    meta: {
      name: string;
      ownerDisplayName: string | null;
      ownerEmail: string;
      mode?: "rules" | "ai" | "hybrid";
      version?: number;
      backfillStatus?: "pending" | "running" | "completed" | "failed";
      createdAt?: Date;
      updatedAt?: Date;
    },
  ): void {
    this.streamMeta.set(streamId, meta);
  }

  seedMessages(streamId: string, rows: SharedStreamMessage[]): void {
    this.messages.set(streamId, [...rows]);
  }

  async insert(input: InsertStreamShareInput): Promise<InsertStreamShareResult> {
    maybeFault(this.fault, "memory share insert failed");
    if (!this.streamMeta.has(input.streamId)) return null;
    const email = input.inviteeEmail.trim().toLowerCase();
    const requestedGrantee = input.granteeId ?? null;
    if (requestedGrantee != null && requestedGrantee === input.ownerId) {
      throw new ShareError(
        "invalid_request",
        400,
        "Share violates stream ownership or invite constraints",
      );
    }
    const now = Date.now();
    /** Snapshots so a failed inviteAudit can undo expiry retirement. */
    const retiredPending: Array<{
      share: StreamShare;
      endedAt: Date | null;
      endedBy: string | null;
    }> = [];
    for (const share of this.shares.values()) {
      if (share.streamId !== input.streamId) continue;
      if (share.status !== "pending") continue;
      if (share.expiresAt.getTime() >= now) continue;
      if (
        share.inviteeEmail === email ||
        (requestedGrantee != null && share.granteeId === requestedGrantee)
      ) {
        retiredPending.push({
          share,
          endedAt: share.endedAt,
          endedBy: share.endedBy,
        });
        share.status = "revoked";
        share.endedAt = new Date();
        share.endedBy = input.ownerId;
      }
    }

    const isLive = (s: StreamShare) =>
      s.status === "active" || (s.status === "pending" && s.expiresAt.getTime() > now);

    const liveForStream = [...this.shares.values()].filter(
      (s) => s.streamId === input.streamId && isLive(s),
    ).length;
    if (liveForStream >= MAX_SHARES_PER_STREAM) {
      return { outcome: "limit_exceeded", limit: "per_stream" };
    }

    const pendingForOwner = [...this.shares.values()].filter(
      (s) => s.ownerId === input.ownerId && s.status === "pending" && s.expiresAt.getTime() > now,
    ).length;
    if (pendingForOwner >= MAX_PENDING_SHARES_PER_OWNER) {
      return { outcome: "limit_exceeded", limit: "pending_owner" };
    }

    const emailExists = [...this.shares.values()].some(
      (s) => s.streamId === input.streamId && isLive(s) && s.inviteeEmail === email,
    );
    if (emailExists) return { outcome: "existing" };

    let bindGrantee = requestedGrantee;
    if (
      bindGrantee != null &&
      [...this.shares.values()].some(
        (s) => s.streamId === input.streamId && isLive(s) && s.granteeId === bindGrantee,
      )
    ) {
      bindGrantee = null;
    }

    this.n += 1;
    const createdAt = new Date();
    const share: StreamShare = {
      id: `10000000-0000-4000-8000-${String(this.n).padStart(12, "0")}`,
      ownerId: input.ownerId,
      streamId: input.streamId,
      inviteeEmail: email,
      granteeId: bindGrantee,
      status: "pending",
      invitedAt: createdAt,
      expiresAt: input.expiresAt ?? new Date(createdAt.getTime() + 14 * 24 * 60 * 60 * 1000),
      acceptedAt: null,
      endedAt: null,
      endedBy: null,
      lastReadAt: null,
    };
    this.shares.set(share.id, share);
    if (input.inviteAudit) {
      if (this.faultInviteAudit) {
        this.shares.delete(share.id);
        for (const retired of retiredPending) {
          retired.share.status = "pending";
          retired.share.endedAt = retired.endedAt;
          retired.share.endedBy = retired.endedBy;
        }
        this.faultInviteAudit = false;
        throw new InfrastructureError("memory share invite audit failed");
      }
      this.inviteAudits.push({
        ownerId: input.ownerId,
        actorId: input.inviteAudit.actorId,
        action: "share.invite",
        streamId: input.streamId,
        ip: input.inviteAudit.ip ?? null,
      });
    }
    return { outcome: "created", share };
  }

  async listByStream(ownerId: string, streamId: string): Promise<StreamShare[] | null> {
    maybeFault(this.fault, "memory share list failed");
    if (!this.streamMeta.has(streamId)) return null;
    return [...this.shares.values()]
      .filter((s) => s.ownerId === ownerId && s.streamId === streamId)
      .map((s) => this.withEffectiveStatus(s))
      .sort((a, b) => b.invitedAt.getTime() - a.invitedAt.getTime());
  }

  async revoke(
    ownerId: string,
    streamId: string,
    shareId: string,
  ): Promise<"revoked" | "already_ended" | "missing"> {
    maybeFault(this.fault, "memory share revoke failed");
    const share = this.shares.get(shareId);
    if (!share || share.ownerId !== ownerId || share.streamId !== streamId) return "missing";
    if (share.status === "declined" || share.status === "revoked") return "already_ended";
    share.status = "revoked";
    share.endedAt = new Date();
    share.endedBy = ownerId;
    return "revoked";
  }

  async listIncoming(input: ListIncomingSharesInput): Promise<IncomingShare[]> {
    maybeFault(this.fault, "memory share list incoming failed");
    return [...this.shares.values()]
      .filter((s) => {
        if (s.granteeId !== input.viewerId) return false;
        return s.status === "active" || s.status === "pending";
      })
      .map((s) => this.toIncoming(s))
      .sort((a, b) => b.invitedAt.getTime() - a.invitedAt.getTime());
  }

  async listSharedStreams(viewerId: string, limit?: number): Promise<SharedStreamListEntry[]> {
    maybeFault(this.fault, "memory shared stream list failed");
    const rows = [...this.shares.values()]
      .filter((s) => s.granteeId === viewerId && s.status === "active")
      .map((s) => {
        const meta = this.streamMeta.get(s.streamId);
        const now = new Date();
        return {
          streamId: s.streamId,
          streamName: meta?.name ?? "",
          mode: meta?.mode ?? "rules",
          version: meta?.version ?? 1,
          backfillStatus: meta?.backfillStatus ?? "completed",
          createdAt: meta?.createdAt ?? now,
          updatedAt: meta?.updatedAt ?? now,
          ownerDisplayName: meta?.ownerDisplayName ?? null,
          ownerEmail: meta?.ownerEmail ?? "",
          shareId: s.id,
          acceptedAt: s.acceptedAt,
        };
      })
      .sort((a, b) => {
        const aAt = a.acceptedAt?.getTime() ?? 0;
        const bAt = b.acceptedAt?.getTime() ?? 0;
        if (bAt !== aAt) return bAt - aAt;
        return b.shareId < a.shareId ? -1 : b.shareId > a.shareId ? 1 : 0;
      });
    return limit === undefined ? rows : rows.slice(0, limit);
  }

  async respond(input: {
    viewerId: string;
    shareId: string;
    accept: boolean;
    ip?: string | null;
  }): Promise<{
    shareId: string;
    streamId: string;
    status: "active" | "declined";
    acceptedAt: Date | null;
    endedAt: Date | null;
  } | null> {
    maybeFault(this.fault, "memory share respond failed");
    const share = this.shares.get(input.shareId);
    if (!share) return null;
    if (share.granteeId !== input.viewerId) return null;
    if (share.status !== "pending") return null;
    if (share.expiresAt.getTime() <= Date.now()) return null;
    if (input.accept) {
      const conflict = [...this.shares.values()].some((s) => {
        if (s.id === share.id) return false;
        if (s.streamId !== share.streamId) return false;
        if (s.granteeId !== input.viewerId) return false;
        if (s.status === "active") return true;
        return s.status === "pending" && s.expiresAt.getTime() > Date.now();
      });
      if (conflict) return null;
      share.status = "active";
      share.acceptedAt = new Date();
      share.endedAt = null;
      share.endedBy = null;
    } else {
      share.status = "declined";
      share.endedAt = new Date();
      share.endedBy = input.viewerId;
    }
    this.transitionAudits.push({
      ownerId: share.ownerId,
      actorId: input.viewerId,
      action: input.accept ? "share.accept" : "share.decline",
      streamId: share.streamId,
      ip: input.ip ?? null,
    });
    if (this.faultAfterTransition) {
      // Simulate atomic failure: roll back the in-memory mutation.
      if (input.accept) {
        share.status = "pending";
        share.acceptedAt = null;
      } else {
        share.status = "pending";
        share.endedAt = null;
        share.endedBy = null;
      }
      this.transitionAudits.pop();
      throw new InfrastructureError("memory share respond audit failed");
    }
    return {
      shareId: share.id,
      streamId: share.streamId,
      status: share.status === "active" ? "active" : "declined",
      acceptedAt: share.acceptedAt,
      endedAt: share.endedAt,
    };
  }

  async leave(input: {
    viewerId: string;
    shareId: string;
    ip?: string | null;
  }): Promise<{ shareId: string; streamId: string; endedAt: Date } | null> {
    maybeFault(this.fault, "memory share leave failed");
    const share = this.shares.get(input.shareId);
    if (!share) return null;
    if (share.granteeId !== input.viewerId) return null;
    if (share.status !== "active") return null;
    const prevEndedAt = share.endedAt;
    const prevEndedBy = share.endedBy;
    share.status = "revoked";
    share.endedAt = new Date();
    share.endedBy = input.viewerId;
    this.transitionAudits.push({
      ownerId: share.ownerId,
      actorId: input.viewerId,
      action: "share.leave",
      streamId: share.streamId,
      ip: input.ip ?? null,
    });
    if (this.faultAfterTransition) {
      share.status = "active";
      share.endedAt = prevEndedAt;
      share.endedBy = prevEndedBy;
      this.transitionAudits.pop();
      throw new InfrastructureError("memory share leave audit failed");
    }
    return { shareId: share.id, streamId: share.streamId, endedAt: share.endedAt };
  }

  async claimPending(input: {
    viewerId: string;
    accountEmail: string;
  }): Promise<Array<{ shareId: string; streamId: string }>> {
    maybeFault(this.fault, "memory claim pending shares failed");
    const email = input.accountEmail.trim().toLowerCase();
    const now = Date.now();
    for (const share of this.shares.values()) {
      if (share.granteeId !== input.viewerId) continue;
      if (share.status !== "pending") continue;
      if (share.expiresAt.getTime() > now) continue;
      share.status = "revoked";
      share.endedAt = new Date();
      share.endedBy = input.viewerId;
    }
    const claimed: Array<{ shareId: string; streamId: string }> = [];
    for (const share of this.shares.values()) {
      if (share.status !== "pending") continue;
      if (share.granteeId != null) continue;
      if (share.expiresAt.getTime() <= now) continue;
      if (share.inviteeEmail !== email) continue;
      const conflict = [...this.shares.values()].some((s) => {
        if (s.streamId !== share.streamId) return false;
        if (s.granteeId !== input.viewerId) return false;
        if (s.status === "active") return true;
        return s.status === "pending" && s.expiresAt.getTime() > now;
      });
      if (conflict) continue;
      share.granteeId = input.viewerId;
      claimed.push({ shareId: share.id, streamId: share.streamId });
    }
    return claimed;
  }

  async pageMessages(input: SharedStreamPageInput): Promise<SharedStreamPageResult> {
    maybeFault(this.fault, "memory shared stream page failed");
    const order = input.order as string;
    if (order !== "received_at" && order !== "sequence") {
      throw new ShareError("invalid_request", 400, "order must be received_at or sequence");
    }
    const share = [...this.shares.values()].find(
      (s) =>
        s.streamId === input.streamId && s.granteeId === input.viewerId && s.status === "active",
    );
    if (!share) return { messages: null };

    let rows = [...(this.messages.get(input.streamId) ?? [])];
    if (input.order === "sequence") {
      rows.sort((a, b) => a.membershipSeq - b.membershipSeq);
      const after = input.afterSeq ?? 0;
      rows = rows.filter((r) => r.membershipSeq > after);
    } else {
      rows.sort((a, b) => {
        const t = b.receivedAtUs - a.receivedAtUs;
        if (t !== 0) return t;
        return b.id < a.id ? -1 : b.id > a.id ? 1 : 0;
      });
      if (input.cursor) {
        rows = rows.filter((r) => {
          if (r.receivedAtUs < input.cursor!.t) return true;
          if (r.receivedAtUs > input.cursor!.t) return false;
          return r.id < input.cursor!.id;
        });
      }
    }
    const limit = Math.min(Math.max(input.limit || 1, 1), 201);
    const page = rows.slice(0, limit);
    share.lastReadAt = new Date();
    this.auditReads.push({
      ownerId: share.ownerId,
      viewerId: input.viewerId,
      streamId: input.streamId,
      messageCount: page.length,
    });
    return { messages: page };
  }

  private withEffectiveStatus(share: StreamShare): StreamShare {
    if (share.status === "pending" && share.expiresAt.getTime() < Date.now()) {
      return { ...share, status: "expired" };
    }
    return share;
  }

  private toIncoming(share: StreamShare): IncomingShare {
    const meta = this.streamMeta.get(share.streamId);
    const effective = this.withEffectiveStatus(share);
    return {
      shareId: share.id,
      streamId: share.streamId,
      streamName: meta?.name ?? "",
      status: effective.status,
      invitedAt: share.invitedAt,
      expiresAt: share.expiresAt,
      acceptedAt: share.acceptedAt,
      ownerDisplayName: meta?.ownerDisplayName ?? null,
      ownerEmail: meta?.ownerEmail ?? "",
    };
  }
}

export class MemorySenderAiOptoutRepository implements SenderAiOptoutRepository {
  fault: FaultSwitch = { throwInfra: false };
  readonly rows: SenderAiOptout[] = [];
  readonly audits: string[] = [];

  async insert(input: InsertSenderAiOptoutInput): Promise<InsertSenderAiOptoutResult> {
    maybeFault(this.fault, "memory sender AI opt-out insert failed");
    const owned = this.rows.filter((r) => r.ownerId === input.ownerId);
    if (owned.length >= MAX_AI_OPTOUTS_PER_OWNER) return { outcome: "limit_exceeded" };
    if (owned.some((r) => r.normalized === input.normalized)) return { outcome: "duplicate" };
    const row: SenderAiOptout = {
      id: input.id,
      ownerId: input.ownerId,
      pattern: input.pattern,
      normalized: input.normalized,
      createdAt: new Date(),
    };
    this.rows.push(row);
    this.audits.push("ai_optout.create");
    return { outcome: "created", optout: row };
  }

  async list(ownerId: string): Promise<SenderAiOptout[]> {
    maybeFault(this.fault, "memory sender AI opt-out list failed");
    return this.rows
      .filter((r) => r.ownerId === ownerId)
      .slice()
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
  }

  async delete(
    ownerId: string,
    id: string,
    _audit: DeleteSenderAiOptoutAudit,
  ): Promise<DeleteSenderAiOptoutResult> {
    maybeFault(this.fault, "memory sender AI opt-out delete failed");
    const idx = this.rows.findIndex((r) => r.ownerId === ownerId && r.id === id);
    if (idx < 0) return "missing";
    this.rows.splice(idx, 1);
    this.audits.push("ai_optout.delete");
    return "deleted";
  }

  async listNormalized(ownerId: string): Promise<Array<{ normalized: string }>> {
    maybeFault(this.fault, "memory sender AI opt-out listNormalized failed");
    return this.rows
      .filter((r) => r.ownerId === ownerId)
      .map((r) => ({ normalized: r.normalized }));
  }
}

export class MemoryAuditRepository implements AuditRepository {
  readonly events: AppendAuditInput[] = [];
  fault?: FaultSwitch;

  async append(input: AppendAuditInput): Promise<void> {
    maybeFault(this.fault, "memory audit append failed");
    this.events.push(input);
  }

  async list(input: ListAuditEntriesInput): Promise<AuditEntryRecord[]> {
    maybeFault(this.fault, "memory audit list failed");
    void input;
    return [];
  }

  async wouldTruncate(input: ExportAuditEntriesInput): Promise<boolean> {
    maybeFault(this.fault, "memory audit wouldTruncate failed");
    void input;
    return false;
  }

  export(input: ExportAuditEntriesInput): AsyncIterable<AuditEntryRecord> {
    maybeFault(this.fault, "memory audit export failed");
    void input;
    return {
      async *[Symbol.asyncIterator]() {},
    };
  }
}
