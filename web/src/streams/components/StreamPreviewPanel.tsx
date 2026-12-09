import type { PreviewState } from "../use-stream-preview";
import { PreviewMatchList } from "./PreviewMatchList";

function statusText(state: PreviewState): string | null {
  if (state.pending) return "Updating…";
  if (state.phase === "empty") {
    return "Add a condition to preview which recent messages would match.";
  }
  if (state.phase === "incomplete") return "Complete every condition to see a preview.";
  if (state.phase === "error") {
    return state.errors.length > 0 ? "Fix the highlighted fields to see a preview." : null;
  }
  return null;
}

/** Announced politely to assistive tech whenever the preview outcome changes. */
function PreviewStatus({ state }: { state: PreviewState }) {
  const text = statusText(state);
  const data = state.phase === "ready" && !state.pending ? state.data : null;
  return (
    <div role="status" aria-live="polite" className="preview-status">
      {text ? <p className="hint">{text}</p> : null}
      {data ? (
        <p className="preview-summary">
          Matched <strong>{data.matched}</strong> of <strong>{data.evaluated}</strong> evaluated
        </p>
      ) : null}
      {data?.note ? <p className="banner banner-warn">{data.note}</p> : null}
    </div>
  );
}

export function StreamPreviewPanel({ state }: { state: PreviewState }) {
  const showMatches = state.phase === "ready" && state.data !== null;
  return (
    <section className="preview-panel" aria-label="Live preview" aria-busy={state.pending}>
      <h2>Live preview</h2>
      <PreviewStatus state={state} />
      {state.phase === "error" && state.message && state.errors.length === 0 ? (
        <p className="banner banner-error" role="alert">
          {state.message}
        </p>
      ) : null}
      {showMatches && state.data ? (
        <div className={state.pending ? "is-stale" : undefined}>
          <PreviewMatchList matches={state.data.matches} />
        </div>
      ) : null}
    </section>
  );
}
