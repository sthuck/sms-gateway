import { beforeEach, describe, expect, it } from "vitest";
import {
  isSafeReturnPath,
  RETURN_PATH_TTL_MS,
  rememberReturnPath,
  returnPathFromState,
  takeReturnPath,
} from "./return-path";

const NOW = 1_000_000;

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

  it("rejects control characters and whitespace that URL parsing would strip or reinterpret", () => {
    expect(isSafeReturnPath("/\t/evil.example")).toBe(false);
    expect(isSafeReturnPath("/\n/evil.example")).toBe(false);
    expect(isSafeReturnPath("/\r/evil.example")).toBe(false);
    expect(isSafeReturnPath("/streams with space")).toBe(false);
    expect(isSafeReturnPath("/streams\u0000")).toBe(false);
    expect(isSafeReturnPath("/streams\u007f")).toBe(false);
  });

  it("requires the resolved URL to stay on the app origin", () => {
    expect(isSafeReturnPath("/streams", "https://app.example")).toBe(true);
    expect(isSafeReturnPath("/@evil.example", "https://app.example")).toBe(true);
  });

  it("round-trips a path once through session storage", () => {
    rememberReturnPath("/streams/new", sessionStorage, NOW);
    expect(takeReturnPath(sessionStorage, NOW + 1000)).toBe("/streams/new");
    expect(takeReturnPath(sessionStorage, NOW + 1000)).toBeNull();
  });

  it("never stores unsafe paths", () => {
    rememberReturnPath("//evil.example");
    rememberReturnPath(null);
    expect(sessionStorage.length).toBe(0);
    sessionStorage.setItem(
      "sms_gateway_return_path",
      JSON.stringify({ path: "https://evil.example", expiresAt: NOW + 1000 }),
    );
    expect(takeReturnPath(sessionStorage, NOW)).toBeNull();
  });

  it("clears an older remembered path when there is no safe path to remember", () => {
    rememberReturnPath("/streams", sessionStorage, NOW);
    rememberReturnPath(null, sessionStorage, NOW + 1);
    expect(sessionStorage.length).toBe(0);
    expect(takeReturnPath(sessionStorage, NOW + 2)).toBeNull();
  });

  it("ignores a remembered path once it is older than the TTL", () => {
    rememberReturnPath("/streams", sessionStorage, NOW);
    expect(takeReturnPath(sessionStorage, NOW + RETURN_PATH_TTL_MS + 1)).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });

  it("tolerates malformed stored values", () => {
    sessionStorage.setItem("sms_gateway_return_path", "/streams");
    expect(takeReturnPath(sessionStorage, NOW)).toBeNull();
    sessionStorage.setItem("sms_gateway_return_path", "{not json");
    expect(takeReturnPath(sessionStorage, NOW)).toBeNull();
  });

  it("reads a safe `from` out of router state", () => {
    expect(returnPathFromState({ from: "/streams" })).toBe("/streams");
    expect(returnPathFromState({ from: "//evil" })).toBeNull();
    expect(returnPathFromState(null)).toBeNull();
  });
});
