import reference from "virtual:api-reference";
import { EndpointCard } from "./EndpointCard";

/**
 * The generated endpoint list. It is the only importer of the spec data, and it is loaded with
 * `React.lazy` (see `ApiReferenceSection`), so none of it is in the main bundle.
 */
export default function ApiReference() {
  return (
    <div>
      <p className="hint">
        Generated from <code>docs/contracts/user-api.yaml</code> at build time: {reference.title}{" "}
        {reference.version}.
      </p>
      {reference.groups.map((group) => (
        <section key={group.tag} aria-labelledby={`tag-${group.tag}`}>
          <h3 id={`tag-${group.tag}`}>{group.tag}</h3>
          {group.description ? <p className="hint">{group.description}</p> : null}
          {group.endpoints.map((endpoint) => (
            <EndpointCard key={endpoint.id} endpoint={endpoint} />
          ))}
        </section>
      ))}
    </div>
  );
}
