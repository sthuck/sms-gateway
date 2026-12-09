import { useSearchParams } from "react-router-dom";
import type { ProblemFieldError } from "../../api/types";
import { FieldErrorText } from "../../streams/components/FieldErrorText";
import { errorsAt, groupFieldErrors } from "../../streams/error-paths";
import {
  AUDIT_ACTOR_LABELS,
  AUDIT_ACTOR_TYPES,
  filtersFromForm,
  filtersToSearch,
  isoToDatetimeLocal,
  type AuditFilters,
} from "../filters";

type Props = { filters: AuditFilters; errors: ProblemFieldError[] };

/** Field paths may carry an index (`actor_type[1]`); the inputs are one per filter. */
const inlinePath = (path: string) => path.replace(/\[\d+\]$/, "");

/** Filters live in the URL: submitting navigates, and the route loader reads the new params. */
export function AuditFilterForm({ filters, errors }: Props) {
  const [, setSearchParams] = useSearchParams();
  const byPath = groupFieldErrors(errors.map((e) => ({ ...e, path: inlinePath(e.path) })));
  const field = (name: string) => {
    const messages = errorsAt(byPath, name);
    const errorId = `error-audit-${name}`;
    return {
      messages,
      errorId,
      props: messages.length ? { "aria-invalid": true as const, "aria-describedby": errorId } : {},
    };
  };
  const action = field("action");
  const streamId = field("stream_id");
  const from = field("from");
  const to = field("to");
  const actorType = field("actor_type");

  return (
    <form
      className="audit-filters"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setSearchParams(filtersToSearch(filtersFromForm(new FormData(event.currentTarget))));
      }}
    >
      <div className="form-field">
        <label htmlFor="audit-action">Action</label>
        <input
          id="audit-action"
          name="action"
          type="text"
          autoComplete="off"
          placeholder="token.create, share.invite"
          defaultValue={filters.action.join(", ")}
          {...action.props}
        />
        <FieldErrorText errorId={action.errorId} messages={action.messages} />
      </div>

      <fieldset className="form-field audit-actors" {...actorType.props}>
        <legend>Done by</legend>
        {AUDIT_ACTOR_TYPES.map((type) => (
          <label key={type} className="audit-check">
            <input
              type="checkbox"
              name="actor_type"
              value={type}
              defaultChecked={filters.actorType.includes(type)}
            />{" "}
            {AUDIT_ACTOR_LABELS[type]}
          </label>
        ))}
        <FieldErrorText errorId={actorType.errorId} messages={actorType.messages} />
      </fieldset>

      <div className="form-field">
        <label htmlFor="audit-stream">Stream ID</label>
        <input
          id="audit-stream"
          name="stream_id"
          type="text"
          className="mono"
          autoComplete="off"
          placeholder="uuid, comma-separated for several"
          defaultValue={filters.streamId.join(", ")}
          {...streamId.props}
        />
        <FieldErrorText errorId={streamId.errorId} messages={streamId.messages} />
      </div>

      <div className="form-field">
        <label htmlFor="audit-from">From</label>
        <input
          id="audit-from"
          name="from"
          type="datetime-local"
          defaultValue={isoToDatetimeLocal(filters.from)}
          {...from.props}
        />
        <FieldErrorText errorId={from.errorId} messages={from.messages} />
      </div>

      <div className="form-field">
        <label htmlFor="audit-to">To</label>
        <input
          id="audit-to"
          name="to"
          type="datetime-local"
          defaultValue={isoToDatetimeLocal(filters.to)}
          {...to.props}
        />
        <FieldErrorText errorId={to.errorId} messages={to.messages} />
      </div>

      <div className="audit-filter-actions">
        <button type="submit" className="btn btn-primary">
          Apply filters
        </button>
        <button type="button" className="btn" onClick={() => setSearchParams({})}>
          Clear
        </button>
      </div>
    </form>
  );
}
