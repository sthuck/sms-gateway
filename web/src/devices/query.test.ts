import { describe, expect, it } from "vitest";
import { devicesListPath } from "./query";

describe("devicesListPath", () => {
  it("builds limit-only and cursor paths", () => {
    expect(devicesListPath({ limit: 50 })).toBe("/v1/devices?limit=50");
    expect(devicesListPath({ limit: 50, cursor: "abc" })).toBe("/v1/devices?limit=50&cursor=abc");
  });
});
