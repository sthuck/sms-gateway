import type { ReferenceEndpoint } from "../reference-types";
import { ParamList } from "./ParamList";

export function EndpointCard({ endpoint }: { endpoint: ReferenceEndpoint }) {
  const headingId = `endpoint-${endpoint.id}`;
  return (
    <article className="ref-endpoint" aria-labelledby={headingId}>
      <h4 id={headingId} className="ref-title">
        <span className={`ref-method ref-method-${endpoint.method.toLowerCase()}`}>
          {endpoint.method}
        </span>{" "}
        <code>{endpoint.path}</code>
      </h4>
      {endpoint.summary ? <p>{endpoint.summary}</p> : null}
      {endpoint.auth.length > 0 ? <p className="hint">Auth: {endpoint.auth.join(", ")}</p> : null}
      <ParamList params={endpoint.params} />
      {endpoint.requestSchema ? (
        <p>
          Request body: <code>{endpoint.requestSchema}</code>
        </p>
      ) : null}
      <ul className="ref-responses" aria-label="Responses">
        {endpoint.responses.map((response) => (
          <li key={response.status}>
            <code>{response.status}</code> {response.schema ? <code>{response.schema}</code> : null}{" "}
            <span className="hint">{response.description}</span>
          </li>
        ))}
      </ul>
    </article>
  );
}
