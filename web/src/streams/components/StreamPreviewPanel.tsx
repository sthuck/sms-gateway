import type { PreviewState } from "../use-stream-preview";
import { PreviewMatchList } from "./PreviewMatchList";

function PreviewBody({ state }: { state: PreviewState }) {
  if (state.phase === "empty") {
    return <p className="hint">Add a condition to preview which recent messages would match.</p>;
  }
  if (state.phase === "incomplete") {
    return <p className="hint">Complete every condition to see a preview.</p>;
  }
  if (state.phase === "error" && state.errors.length > 0) {
    return <p className="hint">Fix the highlighted fields to see a preview.</p>;
  }
  return (
    <>
      {state.phase === "error" && state.message ? (
        <p className="banner banner-error" role="alert">
          {state.message}
        </p>
      ) : null}
      {state.data ? (
        <>
          <p className="preview-summary">
            Matched <strong>{state.data.matched}</strong> of <strong>{state.data.evaluated}</strong>{" "}
            evaluated
          </p>
          {state.data.note ? <p className="banner banner-warn">{state.data.note}</p> : null}
          <PreviewMatchList matches={state.data.matches} />
        </>
      ) : null}
    </>
  );
}

export function StreamPreviewPanel({ state }: { state: PreviewState }) {
  return (
    <section className="preview-panel" aria-label="Live preview">
      <h2>Live preview</h2>
      <p className="hint" role="status">
        {state.pending ? "Updating…" : "\u00a0"}
      </p>
      <PreviewBody state={state} />
    </section>
  );
}
