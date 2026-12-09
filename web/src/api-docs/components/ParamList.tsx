import type { ReferenceParam } from "../reference-types";

export function ParamList({ params }: { params: ReferenceParam[] }) {
  if (params.length === 0) return null;
  return (
    <ul className="ref-params" aria-label="Parameters">
      {params.map((param) => (
        <li key={`${param.in}:${param.name}`}>
          <code>{param.name}</code>{" "}
          <span className="hint">
            {param.in}, {param.type}, {param.required ? "required" : "optional"}
          </span>
          {param.description ? <span className="ref-note"> {param.description}</span> : null}
        </li>
      ))}
    </ul>
  );
}
