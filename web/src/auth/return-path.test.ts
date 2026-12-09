import { beforeEach, describe, expect, it } from "vitest";
import {
  isSafeReturnPath,
  rememberReturnPath,
  returnPathFromState,
  takeReturnPath,
} from "./return-path";

describe("return path", () => {
  beforeEach(() => sessionStorage.clear());

  it("accepts same-origin app paths only", () => {
    expect(isSafeReturnPath("/streams")).toBe(true);
    expect(isSafeReturnPath("/streams/abc/edit?x=1")).toBe(true);
    expect(isSafeReturnPath("//evil.example")).toBe(false);
    expect(isSafeReturnPath("https://evil.example")).toBe(false);
    expect(isSafeReturnPath("/\\evil.example")).toBe(false);
    expect(isSafeReturnPath("streams")).toBe(false);
    expect(isSafeReturnPath("/login")).toBe(false);
    expect(isSafeReturnPath("/login?x=1")).toBe(false);
    expect(isSafeReturnPath(undefined)).toBe(false);
  });

  it("round-trips a path once through session storage", () => {
    rememberReturnPath("/streams/new");
    expect(takeReturnPath()).toBe("/streams/new");
    expect(takeReturnPath()).toBeNull();
  });

  it("never stores unsafe paths", () => {
    rememberReturnPath("//evil.example");
    rememberReturnPath(null);
    expect(sessionStorage.length).toBe(0);
    sessionStorage.setItem("sms_gateway_return_path", "https://evil.example");
    expect(takeReturnPath()).toBeNull();
  });

  it("reads a safe `from` out of router state", () => {
    expect(returnPathFromState({ from: "/streams" })).toBe("/streams");
    expect(returnPathFromState({ from: "//evil" })).toBeNull();
    expect(returnPathFromState(null)).toBeNull();
  });
});
