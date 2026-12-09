import { describe, expect, it } from "vitest";
import { ClassifyMessage } from "../../src/application/use-cases/classify-message.js";
import { PrepareForClassifier } from "../../src/application/use-cases/prepare-for-classifier.js";
import {
  DefaultRuleEvaluator,
  NoopAiEvaluator,
  type AiEvaluator,
  type StreamRule,
} from "../../src/domain/stream/index.js";
import { compileSafeRegex } from "../../src/adapters/re2/index.js";
import type { MembershipCreatedEvent } from "../../src/ports/outbound/membership-notifier.js";
import type { FormatPhoneSender } from "../../src/domain/message/types.js";
import {
  MemoryBodyCodec,
  MemoryMessageRepository,
  MemorySenderAiOptoutRepository,
  MemoryStreamRepository,
} from "./fakes/memory-ports.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const DEVICE = "33333333-3333-4333-8333-333333333333";
const MSG = "44444444-4444-4444-8444-444444444444";

const formatPhone: FormatPhoneSender = (raw) => {
  const digits = raw.replace(/[^\d+]/g, "");
  return digits.startsWith("+") ? digits : null;
};

class RecordingNotifier {
  readonly events: MembershipCreatedEvent[] = [];
  async notifyMembershipCreated(event: MembershipCreatedEvent): Promise<void> {
    this.events.push(event);
  }
}

async function seedMessage(
  messages: MemoryMessageRepository,
  opts: { ownerId?: string; sender?: string; body?: string; id?: string } = {},
) {
  const ownerId = opts.ownerId ?? OWNER;
  const body = opts.body ?? "Your OTP is 123456";
  const codec = new MemoryBodyCodec();
  const ciphertext = await codec.encode({ ownerId, deviceId: DEVICE, deviceMsgId: "m1" }, body);
  messages.seed({
    id: opts.id ?? MSG,
    ownerId,
    deviceId: DEVICE,
    deviceMsgId: "m1",
    sender: opts.sender ?? "+15551212",
    bodyCiphertext: ciphertext,
    receivedAt: new Date("2026-01-01T00:00:00Z"),
    simSlot: 0,
    direction: "inbound",
  });
}

function makePrepare(optouts = new MemorySenderAiOptoutRepository()) {
  return new PrepareForClassifier({
    optouts,
    formatPhone,
    defaultRegion: "IL",
  });
}

function makeClassify(
  overrides: {
    messages?: MemoryMessageRepository;
    streams?: MemoryStreamRepository;
    notifier?: RecordingNotifier;
    aiEvaluator?: AiEvaluator;
    prepare?: PrepareForClassifier;
    optouts?: MemorySenderAiOptoutRepository;
  } = {},
) {
  return new ClassifyMessage({
    messages: overrides.messages ?? new MemoryMessageRepository(),
    streams: overrides.streams ?? new MemoryStreamRepository(),
    bodyCodec: new MemoryBodyCodec(),
    ruleEvaluator: new DefaultRuleEvaluator(compileSafeRegex),
    aiEvaluator: overrides.aiEvaluator ?? new NoopAiEvaluator(),
    notifier: overrides.notifier ?? new RecordingNotifier(),
    prepareForClassifier: overrides.prepare ?? makePrepare(overrides.optouts),
  });
}

describe("ClassifyMessage (STH-24 / STH-29)", () => {
  it("writes memberships for matching streams and notifies once each", async () => {
    const messages = new MemoryMessageRepository();
    const streams = new MemoryStreamRepository();
    const notifier = new RecordingNotifier();
    await seedMessage(messages);

    const match = await streams.insert({
      ownerId: OWNER,
      name: "OTP",
      mode: "rules",
      rulesJson: [{ type: "body_keyword", match: "any", keywords: ["otp"] }],
      aiPrompt: null,
    });
    await streams.insert({
      ownerId: OWNER,
      name: "Banks",
      mode: "rules",
      rulesJson: [{ type: "sender_prefix", value: "Bank" }],
      aiPrompt: null,
    });
    const updated = await streams.update({
      ownerId: OWNER,
      streamId: match.id,
      patch: {
        rulesJson: [
          { type: "body_keyword", match: "any", keywords: ["otp"] },
          { type: "sender_prefix", value: "+1" },
        ],
      },
    });
    expect(updated?.version).toBe(2);

    const classify = makeClassify({ messages, streams, notifier });
    const result = await classify.execute({ ownerId: OWNER, messageId: MSG });
    expect(result.messageFound).toBe(true);
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]).toMatchObject({
      streamId: match.id,
      matchedBy: "rule",
      streamVersion: 2,
    });
    expect(result.notified).toBe(1);
    expect(notifier.events).toHaveLength(1);
    expect(notifier.events[0]).toMatchObject({
      ownerId: OWNER,
      streamId: match.id,
      messageId: MSG,
      matchedBy: "rule",
      streamVersion: 2,
      membershipSeq: 1,
    });

    const members = streams.memberships.get(match.id) ?? [];
    expect(members).toHaveLength(1);
    expect(members[0]?.streamVersion).toBe(2);
  });

  it("is idempotent: second run inserts nothing and does not re-notify", async () => {
    const messages = new MemoryMessageRepository();
    const streams = new MemoryStreamRepository();
    const notifier = new RecordingNotifier();
    await seedMessage(messages);
    const s = await streams.insert({
      ownerId: OWNER,
      name: "OTP",
      mode: "rules",
      rulesJson: [{ type: "body_keyword", match: "any", keywords: ["otp"] }],
      aiPrompt: null,
    });

    const classify = makeClassify({ messages, streams, notifier });
    await classify.execute({ ownerId: OWNER, messageId: MSG });
    const second = await classify.execute({ ownerId: OWNER, messageId: MSG });
    expect(second.matches).toHaveLength(1);
    expect(second.notified).toBe(0);
    expect(notifier.events).toHaveLength(1);
    expect(streams.memberships.get(s.id)).toHaveLength(1);
  });

  it("skips malformed rules_json without breaking other streams", async () => {
    const messages = new MemoryMessageRepository();
    const streams = new MemoryStreamRepository();
    const notifier = new RecordingNotifier();
    await seedMessage(messages);

    const good = await streams.insert({
      ownerId: OWNER,
      name: "Good",
      mode: "rules",
      rulesJson: [{ type: "body_keyword", match: "any", keywords: ["otp"] }],
      aiPrompt: null,
    });
    const bad = await streams.insert({
      ownerId: OWNER,
      name: "Bad",
      mode: "rules",
      rulesJson: [{ type: "sender_equals", value: "+1" }],
      aiPrompt: null,
    });
    const corrupted = streams.byId.get(bad.id)!;
    (corrupted as { rulesJson: unknown }).rulesJson = { not: "an-array" };

    const classify = makeClassify({ messages, streams, notifier });
    const result = await classify.execute({ ownerId: OWNER, messageId: MSG });
    expect(result.skippedStreams).toEqual([{ streamId: bad.id, reason: "malformed_rules_json" }]);
    expect(result.matches.map((m) => m.streamId)).toEqual([good.id]);
    expect(result.notified).toBe(1);
  });

  it("ignores deleted streams and other owners' streams", async () => {
    const messages = new MemoryMessageRepository();
    const streams = new MemoryStreamRepository();
    const notifier = new RecordingNotifier();
    await seedMessage(messages);

    const live = await streams.insert({
      ownerId: OWNER,
      name: "Live",
      mode: "rules",
      rulesJson: [{ type: "body_keyword", match: "any", keywords: ["otp"] }],
      aiPrompt: null,
    });
    const doomed = await streams.insert({
      ownerId: OWNER,
      name: "Doomed",
      mode: "rules",
      rulesJson: [{ type: "body_keyword", match: "any", keywords: ["otp"] }],
      aiPrompt: null,
    });
    await streams.delete(OWNER, doomed.id);

    await streams.insert({
      ownerId: OTHER,
      name: "Other",
      mode: "rules",
      rulesJson: [{ type: "body_keyword", match: "any", keywords: ["otp"] }],
      aiPrompt: null,
    });

    const classify = makeClassify({ messages, streams, notifier });
    const result = await classify.execute({ ownerId: OWNER, messageId: MSG });
    expect(result.matches.map((m) => m.streamId)).toEqual([live.id]);
    expect(notifier.events).toHaveLength(1);
  });

  it("empty rules_json rules stream matches nothing", async () => {
    const messages = new MemoryMessageRepository();
    const streams = new MemoryStreamRepository();
    await seedMessage(messages);
    const empty = await streams.insert({
      ownerId: OWNER,
      name: "Empty",
      mode: "rules",
      rulesJson: [] as StreamRule[],
      aiPrompt: null,
    });
    const live = await streams.insert({
      ownerId: OWNER,
      name: "Live",
      mode: "rules",
      rulesJson: [{ type: "body_keyword", match: "any", keywords: ["otp"] }],
      aiPrompt: null,
    });

    const classify = makeClassify({ messages, streams });
    const result = await classify.execute({ ownerId: OWNER, messageId: MSG });
    expect(result.matches.map((m) => m.streamId)).toEqual([live.id]);
    expect(result.matches.some((m) => m.streamId === empty.id)).toBe(false);
  });

  it("skips ai-only streams when AI is a noop (inactive for rules)", async () => {
    const messages = new MemoryMessageRepository();
    const streams = new MemoryStreamRepository();
    await seedMessage(messages);
    await streams.insert({
      ownerId: OWNER,
      name: "AI",
      mode: "ai",
      rulesJson: [] as StreamRule[],
      aiPrompt: "classify banks",
    });

    const classify = makeClassify({ messages, streams });
    const result = await classify.execute({ ownerId: OWNER, messageId: MSG });
    expect(result.matches).toHaveLength(0);
    expect(result.notified).toBe(0);
  });

  it("returns messageFound=false when message is absent", async () => {
    const classify = makeClassify();
    const result = await classify.execute({ ownerId: OWNER, messageId: MSG });
    expect(result).toEqual({
      messageFound: false,
      matches: [],
      skippedStreams: [],
      notified: 0,
      aiSkippedOptout: false,
    });
  });

  it("opted-out sender never reaches AiEvaluator; non-opted reaches redacted PreparedForAi (STH-29)", async () => {
    const messages = new MemoryMessageRepository();
    const streams = new MemoryStreamRepository();
    const optouts = new MemorySenderAiOptoutRepository();
    await optouts.insert({
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      ownerId: OWNER,
      pattern: "Bank*",
      normalized: "bank*",
      audit: { actorId: OWNER },
    });

    await streams.insert({
      ownerId: OWNER,
      name: "AI",
      mode: "ai",
      rulesJson: [] as StreamRule[],
      aiPrompt: "classify",
    });

    const calls: Array<{ redactedBody: string; senderCategory: string }> = [];
    const spy: AiEvaluator = {
      async evaluate(input) {
        calls.push({
          redactedBody: input.prepared.redactedBody,
          senderCategory: input.prepared.senderCategory,
        });
        return { matched: true, confidence: 0.9 };
      },
    };

    // Opted-out alphanumeric sender — spy must not be called.
    await seedMessage(messages, {
      sender: "BankOfAmerica",
      body: "Your OTP is 482913 card 4111111111111111",
      id: MSG,
    });
    const classifyOptout = makeClassify({ messages, streams, aiEvaluator: spy, optouts });
    const skipped = await classifyOptout.execute({ ownerId: OWNER, messageId: MSG });
    expect(skipped.aiSkippedOptout).toBe(true);
    expect(calls).toHaveLength(0);
    expect(skipped.matches).toHaveLength(0);

    // Non-opted sender — spy sees only redacted body + sender category.
    const msg2 = "55555555-5555-4555-8555-555555555555";
    await seedMessage(messages, {
      sender: "Chase",
      body: "Your OTP is 482913 card 4111111111111111",
      id: msg2,
    });
    const reached = await classifyOptout.execute({ ownerId: OWNER, messageId: msg2 });
    expect(reached.aiSkippedOptout).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.redactedBody).toContain("[OTP]");
    expect(calls[0]!.redactedBody).toContain("[CARD]");
    expect(calls[0]!.redactedBody).not.toContain("482913");
    expect(calls[0]!.redactedBody).not.toContain("4111111111111111");
    expect(calls[0]!.senderCategory).toBe("alphanumeric");
    expect(reached.matches).toHaveLength(1);
    expect(reached.matches[0]?.matchedBy).toBe("ai");
  });
});
