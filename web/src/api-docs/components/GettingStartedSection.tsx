import { Link } from "react-router-dom";
import {
  listStreamsCurl,
  streamMessagesCurl,
  streamPagingCurl,
  streamResumeCurl,
  streamSearchCurl,
  TOKEN_PLACEHOLDER,
} from "../snippets";
import { CopyableSnippet } from "./CopyableSnippet";

export function GettingStartedSection({ origin }: { origin: string }) {
  return (
    <section aria-labelledby="getting-started-heading">
      <h2 id="getting-started-heading">Getting started</h2>
      <ol className="docs-steps">
        <li>
          Create a personal access token on the <Link to="/tokens">Tokens page</Link>. Copy it when
          it is shown: it appears only once. PATs are read-only.
        </li>
        <li>
          Send it as <code>Authorization: Bearer {TOKEN_PLACEHOLDER}</code> on every request. Use{" "}
          <code>{TOKEN_PLACEHOLDER}</code> below as a stand-in for your token.
        </li>
      </ol>
      <p>
        Base URL: <code>{origin}</code>
      </p>

      <h3>List streams</h3>
      <p className="hint">
        Your own streams first, then streams shared with you. <code>limit</code> is 1 to 200.
      </p>
      <CopyableSnippet label="curl: list streams" code={listStreamsCurl(origin)} />

      <h3>Read a stream&apos;s messages</h3>
      <p className="hint">
        Newest first. <code>limit</code> is 1 to 200 (default 50).
      </p>
      <CopyableSnippet label="curl: read stream messages" code={streamMessagesCurl(origin)} />

      <h3>Page with a cursor</h3>
      <p className="hint">
        Pass the previous response&apos;s <code>next_cursor</code> as <code>cursor</code>. A{" "}
        <code>null</code> <code>next_cursor</code> means there are no more pages.
      </p>
      <CopyableSnippet label="curl: next page of messages" code={streamPagingCurl(origin)} />

      <h3>Search message bodies</h3>
      <p className="hint">
        <code>q</code> is a case-insensitive substring match, up to 200 characters, on streams you
        own. A search that hits its scan budget still returns <code>200</code> with a{" "}
        <code>next_cursor</code>; keep paging to scan further.
      </p>
      <CopyableSnippet label="curl: search stream messages" code={streamSearchCurl(origin)} />

      <h3>Resume or poll</h3>
      <p className="hint">
        <code>order=sequence</code> returns oldest first from a cursor and always returns a{" "}
        <code>next_cursor</code>, so you can poll for new messages.
      </p>
      <CopyableSnippet label="curl: resume from a cursor" code={streamResumeCurl(origin)} />
    </section>
  );
}
