import { describe, expect, it } from "vitest";
import {
  auditPath,
  EMPTY_FILTERS,
  filtersFromForm,
  filtersFromSearch,
  filtersToSearch,
  hasActiveFilters,
  isoToDatetimeLocal,
} from "./filters";

describe("audit filters", () => {
  it("round-trips repeated keys through the URL", () => {
    const search = new URLSearchParams(
      "action=token.create&action=share.invite&actor_type=pat&stream_id=s1&from=2026-12-01T00:00:00.000Z&to=2026-12-02T00:00:00.000Z",
    );
    const filters = filtersFromSearch(search);
    expect(filters).toEqual({
      action: ["token.create", "share.invite"],
      actorType: ["pat"],
      streamId: ["s1"],
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-02T00:00:00.000Z",
    });
    expect(filtersToSearch(filters).toString()).toBe(search.toString());
  });

  it("reads the form: lists split on commas and spaces, dates become RFC 3339", () => {
    const form = new FormData();
    form.set("action", "token.create, share.invite  device.pair");
    form.append("actor_type", "pat");
    form.append("actor_type", "grantee");
    form.set("stream_id", "a, b");
    form.set("from", "2026-12-01T10:00");
    form.set("to", "");
    const filters = filtersFromForm(form);
    expect(filters.action).toEqual(["token.create", "share.invite", "device.pair"]);
    expect(filters.actorType).toEqual(["pat", "grantee"]);
    expect(filters.streamId).toEqual(["a", "b"]);
    expect(filters.from).toBe(new Date("2026-12-01T10:00").toISOString());
    expect(filters.to).toBe("");
  });

  it("builds API paths with filters, cursor and format, and omits empty values", () => {
    expect(auditPath("/v1/audit", EMPTY_FILTERS)).toBe("/v1/audit");
    expect(
      auditPath("/v1/audit", { ...EMPTY_FILTERS, actorType: ["pat", "device"] }, { cursor: "c50" }),
    ).toBe("/v1/audit?actor_type=pat&actor_type=device&cursor=c50");
    expect(
      auditPath("/v1/audit/export", { ...EMPTY_FILTERS, action: ["a"] }, { format: "json" }),
    ).toBe("/v1/audit/export?action=a&format=json");
  });

  it("detects active filters and converts timestamps for datetime-local inputs", () => {
    expect(hasActiveFilters(EMPTY_FILTERS)).toBe(false);
    expect(hasActiveFilters({ ...EMPTY_FILTERS, to: "2026-12-01T00:00:00.000Z" })).toBe(true);
    const local = isoToDatetimeLocal(new Date(2026, 11, 3, 4, 5).toISOString());
    expect(local).toBe("2026-12-03T04:05");
    expect(isoToDatetimeLocal("not a date")).toBe("");
    expect(isoToDatetimeLocal("")).toBe("");
  });
});
