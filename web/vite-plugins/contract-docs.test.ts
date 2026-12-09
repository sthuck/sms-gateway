import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { buildApiReference, firstSentence, parseMcpTools } from "./contract-docs";

const read = (relative: string) =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

const spec = parse(read("../../docs/contracts/user-api.yaml")) as {
  paths: Record<string, Record<string, unknown>>;
  tags: { name: string }[];
};

const METHODS = ["get", "post", "put", "patch", "delete"];

describe("buildApiReference (real spec)", () => {
  const reference = buildApiReference(spec);
  const endpoints = reference.groups.flatMap((group) => group.endpoints);

  it("lists every operation in the spec exactly once", () => {
    const expected = Object.entries(spec.paths).flatMap(([path, item]) =>
      METHODS.filter((method) => method in item).map((method) => `${method.toUpperCase()} ${path}`),
    );
    expect(endpoints.map((e) => `${e.method} ${e.path}`).sort()).toEqual(expected.sort());
  });

  it("groups by tag in the spec's tag order", () => {
    const tagNames = spec.tags.map((tag) => tag.name);
    const groupNames = reference.groups.map((group) => group.tag);
    expect(groupNames.filter((name) => tagNames.includes(name))).toEqual(
      tagNames.filter((name) => groupNames.includes(name)),
    );
    expect(groupNames).toContain("Streams");
  });

  it("captures params with type, location and required flag", () => {
    const list = endpoints.find((e) => e.method === "GET" && e.path === "/v1/streams");
    const limit = list?.params.find((param) => param.name === "limit");
    expect(limit).toMatchObject({ in: "query", required: false, type: "integer" });

    const messages = endpoints.find(
      (e) => e.method === "GET" && e.path === "/v1/streams/{id}/messages",
    );
    expect(messages?.params.map((param) => param.name)).toEqual(
      expect.arrayContaining(["id", "limit", "order", "cursor", "q"]),
    );
    expect(messages?.params.find((param) => param.name === "id")).toMatchObject({
      in: "path",
      required: true,
    });
    expect(messages?.params.find((param) => param.name === "order")?.type).toContain(
      "received_at | sequence",
    );
  });

  it("names request and response schemas and auth", () => {
    const invite = endpoints.find(
      (e) => e.method === "POST" && e.path === "/v1/streams/{id}/shares",
    );
    expect(invite?.requestSchema).toBe("CreateStreamShareRequest");
    expect(invite?.responses.find((r) => r.status === "201")?.schema).toBe("CreatedStreamShare");
    expect(invite?.auth).toEqual(["session", "OIDC JWT"]);

    const messages = endpoints.find((e) => e.path === "/v1/streams/{id}/messages");
    expect(messages?.auth).toContain("PAT");
    expect(messages?.responses.find((r) => r.status === "200")?.schema).toBe("StreamMessageList");
  });

  it("resolves $ref responses to their description", () => {
    const remove = endpoints.find((e) => e.method === "DELETE" && e.path === "/v1/ai-optouts/{id}");
    const notFound = remove?.responses.find((r) => r.status === "404");
    expect(notFound?.description).not.toBe("");
    expect(notFound?.schema).toBe("Problem");
  });

  it("rejects a document that is not an object", () => {
    expect(() => buildApiReference("nope")).toThrow();
  });

  it("throws when the spec yields no endpoints, so a renamed `paths` fails the build", () => {
    expect(() => buildApiReference({ openapi: "3.1.0", info: { title: "x" } })).toThrow(
      /No endpoints found/,
    );
    expect(() => buildApiReference({ info: {}, paths: {} })).toThrow(/No endpoints found/);
    expect(() => buildApiReference({ info: {}, pathz: { "/x": { get: {} } } })).toThrow(
      /No endpoints found/,
    );
    expect(() => buildApiReference({ info: {}, paths: { "/x": { parameters: [] } } })).toThrow(
      /No endpoints found/,
    );
  });
});

describe("parseMcpTools", () => {
  it("reads the tools table from docs/mcp.md", () => {
    const tools = parseMcpTools(read("../../docs/mcp.md"));
    expect(tools.map((tool) => tool.name)).toEqual([
      "list_streams",
      "get_stream_messages",
      "search_stream",
    ]);
    expect(tools[0]).toMatchObject({ rest: "GET /v1/streams" });
    expect(tools[0]?.summary).toBe("Own streams and streams shared with the caller.");
    expect(tools.every((tool) => !tool.summary.includes("`") && !tool.summary.includes("**"))).toBe(
      true,
    );
  });

  it("only reads the Tools section", () => {
    const md = [
      "## Tools",
      "",
      "| Tool | REST backing | Notes |",
      "| --- | --- | --- |",
      "| `a_tool` | `GET /x` | Does a thing. More text. |",
      "",
      "## Auth",
      "",
      "| Other | Row | Here |",
      "| `no_tool` | `GET /y` | Ignored. |",
    ].join("\n");
    expect(parseMcpTools(md)).toEqual([
      { name: "a_tool", rest: "GET /x", summary: "Does a thing." },
    ]);
  });
});

describe("firstSentence", () => {
  it("takes the first sentence, collapses whitespace and caps the length", () => {
    expect(firstSentence("Lists  things.\nSecond sentence.")).toBe("Lists things.");
    expect(firstSentence(undefined)).toBe("");
    expect(firstSentence("x".repeat(300)).length).toBeLessThanOrEqual(140);
  });
});
