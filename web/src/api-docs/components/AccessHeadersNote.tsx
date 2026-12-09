import { accessHeadersCurl } from "../snippets";
import { CopyableSnippet } from "./CopyableSnippet";

/** Matches the "Required tunnel access headers" the Tokens page shows for Cloudflare Access. */
export function AccessHeadersNote({ origin }: { origin: string }) {
  return (
    <section aria-labelledby="access-headers-heading">
      <h2 id="access-headers-heading">Behind Cloudflare Access</h2>
      <p>
        If the Tokens page shows <strong>Required tunnel access headers</strong> when you create a
        token, your deployment sits behind Cloudflare Access. Send those{" "}
        <code>CF-Access-Client-Id</code> and <code>CF-Access-Client-Secret</code> headers too, on
        every API call and in your MCP client config. They only get you through the tunnel; the PAT
        is still what authenticates you to the app.
      </p>
      <CopyableSnippet
        label="curl with Cloudflare Access headers"
        code={accessHeadersCurl(origin)}
      />
    </section>
  );
}
