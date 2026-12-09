import { describe, expect, it } from "vitest";
import { wrappedFocusIndex } from "./dialog-focus";

describe("wrappedFocusIndex", () => {
  it("wraps Tab from the last element to the first", () => {
    expect(wrappedFocusIndex(3, 2, false)).toBe(0);
    expect(wrappedFocusIndex(3, 1, false)).toBeNull();
  });

  it("wraps Shift+Tab from the first element to the last", () => {
    expect(wrappedFocusIndex(3, 0, true)).toBe(2);
    expect(wrappedFocusIndex(3, 1, true)).toBeNull();
  });

  it("pulls focus inside when it is outside the dialog", () => {
    expect(wrappedFocusIndex(3, -1, false)).toBe(0);
    expect(wrappedFocusIndex(3, -1, true)).toBe(2);
  });

  it("leaves focus alone when there is nothing focusable", () => {
    expect(wrappedFocusIndex(0, -1, false)).toBeNull();
  });
});
