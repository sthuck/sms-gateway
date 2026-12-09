import mcpTools from "virtual:mcp-tools";
import { mcpConfigJson, mcpHttpExample, mcpUrl } from "../snippets";
import { CopyableSnippet } from "./CopyableSnippet";

/** Tool names and one-line descriptions come from `docs/mcp.md` at build time. */
function McpToolsList() {
  return (
    <ul className="docs-tools">
      {mcpTools.map((tool) => (
        <li key={tool.name}>
          <code>{tool.name}</code> <span className="hint">({tool.rest})</span>
          <br />
          {tool.summary}
        </li>
      ))}
    </ul>
  );
}

export function McpSection({ origin }: { origin: string }) {
  return (
    <section aria-labelledby="mcp-heading">
      <h2 id="mcp-heading">MCP</h2>
      <p>
        Agents can use the same read access through MCP. Server URL: <code>{mcpUrl(origin)}</code>{" "}
        (Streamable HTTP). Authenticate every request with your PAT in the{" "}
        <code>Authorization: Bearer</code> header. Share management is not available over MCP.
      </p>

      <h3>Tools</h3>
      <McpToolsList />

      <h3>Client configuration</h3>
      <CopyableSnippet label="MCP config: generic JSON" code={mcpConfigJson(origin)} />
      <p className="hint">
        Claude Desktop: <code>claude_desktop_config.json</code>. Claude Code can use the same entry.
      </p>
      <CopyableSnippet
        label="MCP config: Claude Desktop / Claude Code"
        code={mcpConfigJson(origin)}
      />
      <p className="hint">
        Cursor: <code>.cursor/mcp.json</code> in a project, or <code>~/.cursor/mcp.json</code>.
      </p>
      <CopyableSnippet label="MCP config: Cursor" code={mcpConfigJson(origin)} />
      <p className="hint">
        With Cloudflare Access in front, add the two <code>CF-Access-*</code> headers to{" "}
        <code>headers</code>:
      </p>
      <CopyableSnippet
        label="MCP config with Cloudflare Access headers"
        code={mcpConfigJson(origin, { withAccessHeaders: true })}
      />

      <h3>Any other client</h3>
      <CopyableSnippet label="Raw request headers" code={mcpHttpExample(origin)} />
    </section>
  );
}
