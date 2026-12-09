import { AccessHeadersNote } from "../api-docs/components/AccessHeadersNote";
import { ApiReferenceSection } from "../api-docs/components/ApiReferenceSection";
import { GettingStartedSection } from "../api-docs/components/GettingStartedSection";
import { McpSection } from "../api-docs/components/McpSection";

export function ApiDocsPage() {
  const origin = window.location.origin;
  return (
    <main className="page docs-page">
      <h1>API &amp; MCP</h1>
      <p className="lede">
        Read your messages and streams from scripts and agents with a personal access token.
      </p>
      <GettingStartedSection origin={origin} />
      <McpSection origin={origin} />
      <AccessHeadersNote origin={origin} />
      <ApiReferenceSection />
    </main>
  );
}
