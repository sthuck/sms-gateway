import { describe, expect, it } from "vitest";
import { ListAuditEntries } from "../../src/application/use-cases/list-audit-entries.js";
import { AuditError } from "../../src/domain/audit/index.js";
import { encodeAuditCursor } from "../../src/domain/audit/index.js";
import type {
  AuditEntryRecord,
  AuditRepository,
  ExportAuditEntriesInput,
  ListAuditEntriesInput,
} from "../../src/ports/outbound/audit-repository.js";

function entry(overrides: Partial<AuditEntryRecord> = {}): AuditEntryRecord {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    ownerId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    actorType: "owner_session",
    actorId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    action: "token.create",
    streamId: null,
    messageCount: null,
    targetType: "owner_access_token",
    targetId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    ip: "127.0.0.1",
    userAgent: null,
    metadata: {},
    occurredAt: new Date("2026-06-01T00:00:00.000Z"),
    occurredAtUs: Date.parse("2026-06-01T00:00:00.000Z") * 1000,
    ...overrides,
  };
}

class FakeAudit implements AuditRepository {
  rows: AuditEntryRecord[] = [];
  lastList: ListAuditEntriesInput | null = null;

  async append(): Promise<void> {}
  async list(input: ListAuditEntriesInput): Promise<AuditEntryRecord[]> {
    this.lastList = input;
    return this.rows.slice(0, input.limit);
  }
  async wouldTruncate(_input: ExportAuditEntriesInput): Promise<boolean> {
    return false;
  }
  export(): AsyncIterable<AuditEntryRecord> {
    return {
      async *[Symbol.asyncIterator]() {},
    };
  }
}

describe("ListAuditEntries (STH-30)", () => {
  it("rejects bad actor_type, stream_id, from>=to, limit, and cursor with field errors", async () => {
    const audit = new FakeAudit();
    const uc = new ListAuditEntries({ audit });
    const ownerId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    await expect(uc.execute({ ownerId, actorType: "agent" })).rejects.toBeInstanceOf(AuditError);
    await expect(uc.execute({ ownerId, actorType: "agent" })).rejects.toMatchObject({
      code: "invalid_request",
      errors: [expect.objectContaining({ path: "actor_type" })],
    });

    await expect(uc.execute({ ownerId, streamId: "not-a-uuid" })).rejects.toMatchObject({
      errors: [expect.objectContaining({ path: "stream_id" })],
    });

    await expect(
      uc.execute({
        ownerId,
        from: "2026-06-02T00:00:00.000Z",
        to: "2026-06-01T00:00:00.000Z",
      }),
    ).rejects.toMatchObject({ errors: [expect.objectContaining({ path: "from" })] });

    await expect(uc.execute({ ownerId, limit: 201 })).rejects.toMatchObject({
      errors: [expect.objectContaining({ path: "limit" })],
    });

    await expect(uc.execute({ ownerId, cursor: "not-a-cursor" })).rejects.toMatchObject({
      errors: [expect.objectContaining({ path: "cursor" })],
    });
  });

  it("passes stream_id filters through and redacts grantee client hints", async () => {
    const audit = new FakeAudit();
    const streamId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    audit.rows = [
      entry({
        actorType: "grantee",
        action: "share.read",
        streamId,
        ip: "203.0.113.9",
        userAgent: "GranteeUA",
      }),
      entry({
        id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        actorType: "owner_session",
        action: "share.invite",
        streamId,
        ip: "198.51.100.1",
        userAgent: "OwnerUA",
        occurredAtUs: Date.parse("2026-05-01T00:00:00.000Z") * 1000,
      }),
    ];
    const uc = new ListAuditEntries({ audit });
    const ownerId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    const result = await uc.execute({ ownerId, streamId, limit: 10 });
    expect(audit.lastList?.filters.streamIds).toEqual([streamId]);
    const grantee = result.entries.find((e) => e.actorType === "grantee")!;
    expect(grantee.ip).toBeNull();
    expect(grantee.userAgent).toBeNull();
    const ownerRow = result.entries.find((e) => e.actorType === "owner_session")!;
    expect(ownerRow.ip).toBe("198.51.100.1");
    expect(ownerRow.userAgent).toBe("OwnerUA");
  });

  it("pages with next_cursor when more rows exist", async () => {
    const audit = new FakeAudit();
    const a = entry({ id: "11111111-1111-4111-8111-111111111111", occurredAtUs: 2_000_000 });
    const b = entry({ id: "22222222-2222-4222-8222-222222222222", occurredAtUs: 1_000_000 });
    audit.rows = [a, b];
    const uc = new ListAuditEntries({ audit });
    const result = await uc.execute({
      ownerId: a.ownerId,
      limit: 1,
    });
    expect(result.entries).toHaveLength(1);
    expect(result.nextCursor).toBe(encodeAuditCursor({ t: a.occurredAtUs, id: a.id }));
    expect(audit.lastList?.limit).toBe(2);
  });
});
