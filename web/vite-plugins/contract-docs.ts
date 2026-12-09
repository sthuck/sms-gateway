import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import type { Plugin } from "vite";
import type {
  ApiReference,
  McpTool,
  ReferenceEndpoint,
  ReferenceGroup,
  ReferenceParam,
  ReferenceResponse,
} from "../src/api-docs/reference-types";

/**
 * Build-time docs data, so the in-app "API & MCP" page cannot drift from the repo:
 *
 * - `virtual:api-reference` is generated from `docs/contracts/user-api.yaml`.
 * - `virtual:mcp-tools` is generated from the "Tools" table in `docs/mcp.md`.
 */

const SPEC_URL = new URL("../../docs/contracts/user-api.yaml", import.meta.url);
const MCP_DOC_URL = new URL("../../docs/mcp.md", import.meta.url);

const METHODS = ["get", "post", "put", "patch", "delete"] as const;

const AUTH_LABELS: Record<string, string> = {
  sessionCookie: "session",
  bearerJwt: "OIDC JWT",
  bearerAuth: "PAT",
};

type Obj = Record<string, unknown>;

const isObj = (value: unknown): value is Obj =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function refName(ref: unknown): string | null {
  return typeof ref === "string" ? (ref.split("/").pop() ?? null) : null;
}

/** First sentence, whitespace collapsed, capped so one-line summaries stay one line. */
export function firstSentence(text: unknown, max = 140): string {
  if (typeof text !== "string") return "";
  const flat = text.replace(/\s+/g, " ").trim();
  const end = flat.search(/[.!?](\s|$)/);
  const sentence = end >= 0 ? flat.slice(0, end + 1) : flat;
  return sentence.length > max ? `${sentence.slice(0, max - 1).trimEnd()}…` : sentence;
}

function describeSchema(schema: unknown): string {
  if (!isObj(schema)) return "any";
  const name = refName(schema["$ref"]);
  if (name) return name;
  const type = Array.isArray(schema["type"]) ? schema["type"].join(" | ") : schema["type"];
  if (Array.isArray(schema["enum"]))
    return `${String(type ?? "string")}: ${schema["enum"].join(" | ")}`;
  if (type === "array") return `array of ${describeSchema(schema["items"])}`;
  const format = typeof schema["format"] === "string" ? ` (${schema["format"]})` : "";
  return `${String(type ?? "object")}${format}`;
}

function resolve(doc: Obj, node: unknown): unknown {
  if (!isObj(node)) return node;
  const ref = node["$ref"];
  if (typeof ref !== "string" || !ref.startsWith("#/")) return node;
  return ref
    .slice(2)
    .split("/")
    .reduce<unknown>((acc, key) => (isObj(acc) ? acc[key] : undefined), doc);
}

function buildParams(doc: Obj, raw: unknown): ReferenceParam[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const param = resolve(doc, item);
    if (!isObj(param) || typeof param["name"] !== "string") return [];
    return [
      {
        name: param["name"],
        in: String(param["in"] ?? "query"),
        required: param["required"] === true,
        type: describeSchema(param["schema"]),
        description: firstSentence(param["description"]) || null,
      },
    ];
  });
}

function jsonSchemaName(doc: Obj, content: unknown): string | null {
  if (!isObj(content)) return null;
  const media = Object.entries(content).find(([type]) => type.includes("json"));
  const schema = media && isObj(media[1]) ? media[1]["schema"] : undefined;
  if (!isObj(schema)) return null;
  return refName(schema["$ref"]) ?? (resolve(doc, schema) === schema ? "object" : null);
}

function buildResponses(doc: Obj, raw: unknown): ReferenceResponse[] {
  if (!isObj(raw)) return [];
  return Object.entries(raw).map(([status, value]) => {
    const response = resolve(doc, value);
    const body = isObj(response) ? response : {};
    return {
      status,
      description: firstSentence(body["description"]),
      schema: jsonSchemaName(doc, body["content"]),
    };
  });
}

function buildAuth(doc: Obj, operation: Obj): string[] {
  const security = operation["security"] ?? doc["security"];
  if (!Array.isArray(security)) return [];
  const names = security.flatMap((requirement) =>
    isObj(requirement) ? Object.keys(requirement) : [],
  );
  return [...new Set(names)].map((name) => AUTH_LABELS[name] ?? name);
}

function buildEndpoint(
  doc: Obj,
  path: string,
  method: string,
  operation: Obj,
  pathParams: unknown,
): ReferenceEndpoint {
  const body = isObj(operation["requestBody"]) ? operation["requestBody"] : null;
  const requestSchema = body ? (jsonSchemaName(doc, body["content"]) ?? "object") : null;
  const operationId =
    typeof operation["operationId"] === "string" ? operation["operationId"] : null;
  return {
    id: operationId ?? `${method}-${path}`,
    method: method.toUpperCase(),
    path,
    summary: typeof operation["summary"] === "string" ? operation["summary"] : "",
    auth: buildAuth(doc, operation),
    params: [...buildParams(doc, pathParams), ...buildParams(doc, operation["parameters"])],
    requestSchema,
    responses: buildResponses(doc, operation["responses"]),
  };
}

/** Group every operation in the spec by its first tag, in the spec's own tag order. */
export function buildApiReference(doc: unknown): ApiReference {
  if (!isObj(doc)) throw new Error("OpenAPI document must be an object");
  const info = isObj(doc["info"]) ? doc["info"] : {};
  const tagOrder = Array.isArray(doc["tags"]) ? doc["tags"].filter(isObj) : [];
  const groups = new Map<string, ReferenceGroup>(
    tagOrder.map((tag) => [
      String(tag["name"]),
      { tag: String(tag["name"]), description: firstSentence(tag["description"]), endpoints: [] },
    ]),
  );

  const paths = isObj(doc["paths"]) ? doc["paths"] : {};
  for (const [path, item] of Object.entries(paths)) {
    if (!isObj(item)) continue;
    for (const method of METHODS) {
      const operation = item[method];
      if (!isObj(operation)) continue;
      const tags = Array.isArray(operation["tags"]) ? operation["tags"] : [];
      const tag = typeof tags[0] === "string" ? tags[0] : "Other";
      const group = groups.get(tag) ?? { tag, description: "", endpoints: [] };
      groups.set(tag, group);
      group.endpoints.push(buildEndpoint(doc, path, method, operation, item["parameters"]));
    }
  }

  const populated = [...groups.values()].filter((group) => group.endpoints.length > 0);
  if (populated.length === 0) {
    throw new Error("No endpoints found in the OpenAPI document (is `paths` missing or renamed?)");
  }

  return {
    title: String(info["title"] ?? "API"),
    version: String(info["version"] ?? ""),
    groups: populated,
  };
}

const stripMarkdown = (text: string) =>
  text.replace(/\*\*/g, "").replace(/`/g, "").replace(/\s+/g, " ").trim();

/** Rows of the first table under the `## Tools` heading of docs/mcp.md. */
export function parseMcpTools(markdown: string): McpTool[] {
  const section = markdown.split(/^## Tools\s*$/m)[1]?.split(/^## /m)[0] ?? "";
  return section
    .split("\n")
    .filter((line) => line.startsWith("|") && !/^\|\s*(Tool|-)/.test(line))
    .flatMap((line) => {
      const cells = line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim());
      const [tool, rest, notes] = cells;
      if (!tool || !rest || !notes) return [];
      return [
        {
          name: stripMarkdown(tool),
          rest: stripMarkdown(rest),
          summary: firstSentence(stripMarkdown(notes)),
        },
      ];
    });
}

const API_ID = "virtual:api-reference";
const MCP_ID = "virtual:mcp-tools";
const resolved = (id: string) => `\0${id}`;

export function contractDocsPlugin(): Plugin {
  return {
    name: "contract-docs",
    resolveId(id) {
      return id === API_ID || id === MCP_ID ? resolved(id) : null;
    },
    load(id) {
      if (id === resolved(API_ID)) {
        const file = fileURLToPath(SPEC_URL);
        this.addWatchFile(file);
        const reference = buildApiReference(parse(readFileSync(file, "utf8")));
        return `export default ${JSON.stringify(reference)};`;
      }
      if (id === resolved(MCP_ID)) {
        const file = fileURLToPath(MCP_DOC_URL);
        this.addWatchFile(file);
        const tools = parseMcpTools(readFileSync(file, "utf8"));
        if (tools.length === 0) throw new Error(`No MCP tools found in ${file}`);
        return `export default ${JSON.stringify(tools)};`;
      }
      return null;
    },
  };
}
