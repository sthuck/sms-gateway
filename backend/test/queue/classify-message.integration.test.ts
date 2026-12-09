import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import type { PgBoss } from "pg-boss";
import { IdentityBodyCodec } from "../../src/adapters/body-codec/index.js";
import { withOwner } from "../../src/adapters/db-postgres/with-owner.js";
import { PgMessageRepository } from "../../src/adapters/db-postgres/message-repository.js";
import { PgStreamRepository } from "../../src/adapters/db-postgres/stream-repository.js";
import {
  createMessageCreatedHandler,
  ensureQueues,
  PgBossQueuePublisher,
  registerOwnerHandler,
  startBoss,
} from "../../src/adapters/queue-pgboss/index.js";
import { ClassifyMessage } from "../../src/application/use-cases/classify-message.js";
import { PrepareForClassifier } from "../../src/application/use-cases/prepare-for-classifier.js";
import { PgSenderAiOptoutRepository } from "../../src/adapters/db-postgres/sender-ai-optout-repository.js";
import { formatPhoneSender } from "../../src/adapters/phone/index.js";
import { AI_OPTOUT_DEFAULT_PHONE_REGION } from "../../src/domain/ai/index.js";
import { DefaultRuleEvaluator, NoopAiEvaluator } from "../../src/domain/stream/index.js";
import { compileSafeRegex } from "../../src/adapters/re2/index.js";
import { createLogger } from "../../src/logger.js";
import type { MembershipCreatedEvent } from "../../src/ports/outbound/membership-notifier.js";
import {
  appDatabaseUrl,
  canConnect,
  createAdminPool,
  createAppPool,
  migrateDatabaseUrl,
  resetSchema,
  runMigrations,
  seedTwoOwners,
} from "../helpers/pg.js";

const migratorOk = await canConnect(migrateDatabaseUrl());
const appOk = await canConnect(appDatabaseUrl());
if (!migratorOk && process.env.CI === "true") {
  throw new Error(`Postgres migrator unreachable at ${migrateDatabaseUrl()}`);
}

class RecordingNotifier {
  readonly events: MembershipCreatedEvent[] = [];
  async notifyMembershipCreated(event: MembershipCreatedEvent): Promise<void> {
    this.events.push(event);
  }
  clear(): void {
    this.events.length = 0;
  }
}

describe.skipIf(!migratorOk || !appOk)("classify message.created (STH-24, postgres)", () => {
  let admin: Pool;
  let app: Pool;
  let boss: PgBoss;
  let queue: PgBossQueuePublisher;
  let ownerA: string;
  let ownerB: string;
  let deviceA: string;
  let messages: PgMessageRepository;
  let streams: PgStreamRepository;
  let notifier: RecordingNotifier;
  let classify: ClassifyMessage;

  beforeAll(async () => {
    admin = createAdminPool();
    await resetSchema(admin);
    await runMigrations("up");
    const seeded = await seedTwoOwners(admin);
    ownerA = seeded.ownerA;
    ownerB = seeded.ownerB;
    deviceA = seeded.deviceA;
    app = createAppPool();
    boss = await startBoss({
      connectionString: appDatabaseUrl(),
      installSchema: false,
      applicationName: "test-classify",
      supervise: false,
      test: { __test__enableSpies: true },
    });
    await ensureQueues(boss, { retryLimit: 0 });
    queue = new PgBossQueuePublisher(boss);
    messages = new PgMessageRepository(app, queue);
    streams = new PgStreamRepository(app, queue);
    notifier = new RecordingNotifier();
    classify = new ClassifyMessage({
      messages,
      streams,
      bodyCodec: new IdentityBodyCodec(),
      ruleEvaluator: new DefaultRuleEvaluator(compileSafeRegex),
      aiEvaluator: new NoopAiEvaluator(),
      notifier,
      prepareForClassifier: new PrepareForClassifier({
        optouts: new PgSenderAiOptoutRepository(app),
        formatPhone: formatPhoneSender,
        defaultRegion: AI_OPTOUT_DEFAULT_PHONE_REGION,
      }),
    });
  }, 180_000);

  afterAll(async () => {
    await boss?.stop({ graceful: false, timeout: 5_000 }).catch(() => undefined);
    await app?.end().catch(() => undefined);
    await admin?.end().catch(() => undefined);
  });

  beforeEach(async () => {
    notifier.clear();
    await admin.query(`DELETE FROM stream_membership`);
    await admin.query(`DELETE FROM streams`);
    await admin.query(`DELETE FROM messages`);
    await admin.query(`DELETE FROM queue_processed_jobs`);
    await admin.query(`DELETE FROM pgboss.job`).catch(() => undefined);
  });

  async function insertMessage(opts: {
    ownerId: string;
    deviceId: string;
    sender: string;
    body: string;
    deviceMsgId: string;
    /** When true, also publish message.created via the repository path. */
    publish?: boolean;
  }): Promise<string> {
    const codec = new IdentityBodyCodec();
    const bodyCiphertext = await codec.encode(
      { ownerId: opts.ownerId, deviceId: opts.deviceId, deviceMsgId: opts.deviceMsgId },
      opts.body,
    );
    if (opts.publish) {
      const rows = await messages.upsertBatch({
        ownerId: opts.ownerId,
        deviceId: opts.deviceId,
        messages: [
          {
            deviceMsgId: opts.deviceMsgId,
            sender: opts.sender,
            bodyCiphertext,
            receivedAt: new Date(),
            simSlot: 0,
            direction: "inbound",
          },
        ],
      });
      const id = rows[0]?.id;
      if (!id) throw new Error("expected accepted message id");
      return id;
    }

    // Direct insert (no queue publish) so unit-style classify tests stay isolated.
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO messages (
         owner_id, device_id, device_msg_id, sender, body_ciphertext,
         received_at, sim_slot, direction
       ) VALUES ($1, $2, $3, $4, $5, now(), 0, 'inbound')
       RETURNING id`,
      [opts.ownerId, opts.deviceId, opts.deviceMsgId, opts.sender, Buffer.from(bodyCiphertext)],
    );
    return rows[0]!.id;
  }

  async function countMemberships(streamId: string): Promise<number> {
    const { rows } = await admin.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM stream_membership WHERE stream_id = $1`,
      [streamId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  it("message.created leads to the right memberships with stream_version", async () => {
    const otp = await streams.insert({
      ownerId: ownerA,
      name: "OTP",
      mode: "rules",
      rulesJson: [{ type: "body_keyword", match: "any", keywords: ["otp"] }],
      aiPrompt: null,
    });
    const bumped = await streams.update({
      ownerId: ownerA,
      streamId: otp.id,
      patch: {
        rulesJson: [
          { type: "body_keyword", match: "any", keywords: ["otp"] },
          { type: "sender_prefix", value: "+1" },
        ],
      },
    });
    expect(bumped?.version).toBe(2);

    await streams.insert({
      ownerId: ownerA,
      name: "Banks",
      mode: "rules",
      rulesJson: [{ type: "sender_equals", value: "Bank" }],
      aiPrompt: null,
    });

    const messageId = await insertMessage({
      ownerId: ownerA,
      deviceId: deviceA,
      sender: "+15551212",
      body: "Your OTP is 999",
      deviceMsgId: "cls-1",
    });

    const result = await classify.execute({ ownerId: ownerA, messageId });
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]).toMatchObject({
      streamId: otp.id,
      matchedBy: "rule",
      streamVersion: 2,
    });
    expect(result.notified).toBe(1);
    expect(notifier.events).toHaveLength(1);

    const rows = await withOwner(app, ownerA, async (client) => {
      const r = await client.query<{
        stream_id: string;
        matched_by: string;
        stream_version: number;
        membership_seq: string;
      }>(
        `SELECT stream_id, matched_by, stream_version, membership_seq::text
         FROM stream_membership WHERE message_id = $1`,
        [messageId],
      );
      return r.rows;
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      stream_id: otp.id,
      matched_by: "rule",
      stream_version: 2,
    });
    expect(Number(rows[0]!.membership_seq)).toBeGreaterThanOrEqual(1);
  });

  it("running the handler twice gives no duplicates and notifies once", async () => {
    const otp = await streams.insert({
      ownerId: ownerA,
      name: "OTP",
      mode: "rules",
      rulesJson: [{ type: "body_keyword", match: "any", keywords: ["otp"] }],
      aiPrompt: null,
    });
    const messageId = await insertMessage({
      ownerId: ownerA,
      deviceId: deviceA,
      sender: "+15551212",
      body: "OTP 1",
      deviceMsgId: "cls-2",
    });

    await classify.execute({ ownerId: ownerA, messageId });
    await classify.execute({ ownerId: ownerA, messageId });

    expect(await countMemberships(otp.id)).toBe(1);
    expect(notifier.events).toHaveLength(1);
  });

  it("ignores deleted streams and ai-only (inactive) streams", async () => {
    const live = await streams.insert({
      ownerId: ownerA,
      name: "Live",
      mode: "rules",
      rulesJson: [{ type: "body_keyword", match: "any", keywords: ["otp"] }],
      aiPrompt: null,
    });
    const doomed = await streams.insert({
      ownerId: ownerA,
      name: "Doomed",
      mode: "rules",
      rulesJson: [{ type: "body_keyword", match: "any", keywords: ["otp"] }],
      aiPrompt: null,
    });
    await streams.delete(ownerA, doomed.id);
    await streams.insert({
      ownerId: ownerA,
      name: "AI only",
      mode: "ai",
      rulesJson: [],
      aiPrompt: "banks",
    });

    const messageId = await insertMessage({
      ownerId: ownerA,
      deviceId: deviceA,
      sender: "+15551212",
      body: "OTP please",
      deviceMsgId: "cls-3",
    });

    const result = await classify.execute({ ownerId: ownerA, messageId });
    expect(result.matches.map((m) => m.streamId)).toEqual([live.id]);
    expect(await countMemberships(live.id)).toBe(1);
  });

  it("owner isolation: owner B streams never match owner A messages", async () => {
    const streamB = await streams.insert({
      ownerId: ownerB,
      name: "B OTP",
      mode: "rules",
      rulesJson: [{ type: "body_keyword", match: "any", keywords: ["otp"] }],
      aiPrompt: null,
    });
    const messageId = await insertMessage({
      ownerId: ownerA,
      deviceId: deviceA,
      sender: "+15551212",
      body: "OTP cross",
      deviceMsgId: "cls-4",
    });

    const result = await classify.execute({ ownerId: ownerA, messageId });
    expect(result.matches).toHaveLength(0);
    expect(await countMemberships(streamB.id)).toBe(0);

    // Even a direct classify under owner B cannot see owner A's message.
    const asB = await classify.execute({ ownerId: ownerB, messageId });
    expect(asB.messageFound).toBe(false);
  });

  it("empty rules_json stream matches nothing (STH-104)", async () => {
    const empty = await streams.insert({
      ownerId: ownerA,
      name: "Empty rules",
      mode: "rules",
      rulesJson: [],
      aiPrompt: null,
    });
    const live = await streams.insert({
      ownerId: ownerA,
      name: "Live OTP",
      mode: "rules",
      rulesJson: [{ type: "body_keyword", match: "any", keywords: ["otp"] }],
      aiPrompt: null,
    });

    const messageId = await insertMessage({
      ownerId: ownerA,
      deviceId: deviceA,
      sender: "+15551212",
      body: "OTP should not fill empty stream",
      deviceMsgId: "cls-empty-rules",
    });

    const result = await classify.execute({ ownerId: ownerA, messageId });
    expect(result.matches.map((m) => m.streamId)).toEqual([live.id]);
    expect(await countMemberships(empty.id)).toBe(0);
    expect(await countMemberships(live.id)).toBe(1);
  });

  it("skips malformed rules_json without failing the job", async () => {
    const good = await streams.insert({
      ownerId: ownerA,
      name: "Good",
      mode: "rules",
      rulesJson: [{ type: "body_keyword", match: "any", keywords: ["otp"] }],
      aiPrompt: null,
    });
    const bad = await streams.insert({
      ownerId: ownerA,
      name: "Bad",
      mode: "rules",
      rulesJson: [{ type: "sender_equals", value: "+1" }],
      aiPrompt: null,
    });
    await admin.query(`UPDATE streams SET rules_json = '{"nope":true}'::jsonb WHERE id = $1`, [
      bad.id,
    ]);

    const messageId = await insertMessage({
      ownerId: ownerA,
      deviceId: deviceA,
      sender: "+15551212",
      body: "OTP safe",
      deviceMsgId: "cls-5",
    });

    const result = await classify.execute({ ownerId: ownerA, messageId });
    expect(result.skippedStreams.some((s) => s.streamId === bad.id)).toBe(true);
    expect(result.matches.map((m) => m.streamId)).toEqual([good.id]);
    expect(await countMemberships(good.id)).toBe(1);
  });

  it("queue handler path classifies a published message.created job", async () => {
    const otp = await streams.insert({
      ownerId: ownerA,
      name: "Handler OTP",
      mode: "rules",
      rulesJson: [{ type: "body_keyword", match: "any", keywords: ["otp"] }],
      aiPrompt: null,
    });

    const log = createLogger("silent");
    const handler = createMessageCreatedHandler({ classifyMessage: classify });
    await registerOwnerHandler(boss, "message.created", handler, {
      pool: app,
      log,
      pollingIntervalSeconds: 0.5,
    });

    const messageId = await insertMessage({
      ownerId: ownerA,
      deviceId: deviceA,
      sender: "+15551212",
      body: "OTP via queue handler",
      deviceMsgId: `cls-handler-${Date.now()}`,
      publish: true,
    });

    const deadline = Date.now() + 4_000;
    let count = 0;
    while (Date.now() < deadline) {
      count = await countMemberships(otp.id);
      if (count >= 1) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(count).toBe(1);
    expect(notifier.events.some((e) => e.messageId === messageId)).toBe(true);
  }, 30_000);
});
