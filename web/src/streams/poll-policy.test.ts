import { describe, expect, it } from "vitest";
import {
  isPollStalled,
  nextPollDelayMs,
  POLL_MAX_ATTEMPTS,
  POLL_MAX_DELAY_MS,
  pollDelayMs,
} from "./poll-policy";

const base = { active: true, gone: false, attempts: 0, visible: true, baseMs: 2000 };

describe("poll policy", () => {
  it("backs off in steps up to a cap", () => {
    expect(pollDelayMs(0, 2000)).toBe(2000);
    expect(pollDelayMs(4, 2000)).toBe(2000);
    expect(pollDelayMs(5, 2000)).toBe(4000);
    expect(pollDelayMs(10, 2000)).toBe(8000);
    expect(pollDelayMs(100, 2000)).toBe(POLL_MAX_DELAY_MS);
  });

  it("polls only while active, present and visible", () => {
    expect(nextPollDelayMs(base)).toBe(2000);
    expect(nextPollDelayMs({ ...base, active: false })).toBeNull();
    expect(nextPollDelayMs({ ...base, gone: true })).toBeNull();
    expect(nextPollDelayMs({ ...base, visible: false })).toBeNull();
  });

  it("stops after the poll budget and reports a stall", () => {
    const spent = { ...base, attempts: POLL_MAX_ATTEMPTS };
    expect(nextPollDelayMs(spent)).toBeNull();
    expect(isPollStalled(spent)).toBe(true);
    expect(isPollStalled({ ...spent, active: false })).toBe(false);
    expect(isPollStalled({ ...spent, gone: true })).toBe(false);
    expect(isPollStalled({ ...base, attempts: POLL_MAX_ATTEMPTS - 1 })).toBe(false);
  });
});
