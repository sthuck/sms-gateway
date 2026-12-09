import { describe, expect, it } from "vitest";
import { redactForeignActorClientHints } from "../../src/domain/audit/index.js";

describe("redactForeignActorClientHints (STH-30)", () => {
  it("nulls ip and user_agent for grantee actors; keeps them for owner actors", () => {
    const grantee = redactForeignActorClientHints({
      actorType: "grantee" as const,
      ip: "203.0.113.9",
      userAgent: "GranteeUA",
    });
    expect(grantee.ip).toBeNull();
    expect(grantee.userAgent).toBeNull();

    for (const actorType of ["owner_session", "pat", "device"] as const) {
      const kept = redactForeignActorClientHints({
        actorType,
        ip: "198.51.100.1",
        userAgent: "OwnerUA",
      });
      expect(kept.ip).toBe("198.51.100.1");
      expect(kept.userAgent).toBe("OwnerUA");
    }
  });
});
