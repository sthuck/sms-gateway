declare module "virtual:api-reference" {
  const reference: import("./reference-types").ApiReference;
  export default reference;
}

declare module "virtual:mcp-tools" {
  const tools: import("./reference-types").McpTool[];
  export default tools;
}
