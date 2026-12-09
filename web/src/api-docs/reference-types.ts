/** Shapes of the data the build-time plugin (`vite-plugins/contract-docs.ts`) generates. */

export type ReferenceParam = {
  name: string;
  in: string;
  required: boolean;
  /** `integer`, `string (uuid)`, `string: a | b`, … */
  type: string;
  description: string | null;
};

export type ReferenceResponse = {
  status: string;
  description: string;
  /** Component schema name (e.g. `StreamList`), or null when the response has no JSON body. */
  schema: string | null;
};

export type ReferenceEndpoint = {
  id: string;
  method: string;
  path: string;
  summary: string;
  /** Human labels for the accepted credentials, e.g. `session`, `OIDC JWT`, `PAT`. */
  auth: string[];
  params: ReferenceParam[];
  /** Request body schema name, `object` for an inline schema, or null when there is no body. */
  requestSchema: string | null;
  responses: ReferenceResponse[];
};

export type ReferenceGroup = {
  tag: string;
  description: string;
  endpoints: ReferenceEndpoint[];
};

export type ApiReference = {
  title: string;
  version: string;
  groups: ReferenceGroup[];
};

export type McpTool = {
  name: string;
  /** The REST call backing the tool, e.g. `GET /v1/streams`. */
  rest: string;
  /** First sentence of the docs/mcp.md note. */
  summary: string;
};
