import { lazy, Suspense } from "react";

const ApiReference = lazy(() => import("./ApiReference"));

export function ApiReferenceSection() {
  return (
    <section aria-labelledby="api-reference-heading">
      <h2 id="api-reference-heading">API reference</h2>
      <Suspense fallback={<p className="hint">Loading API reference…</p>}>
        <ApiReference />
      </Suspense>
    </section>
  );
}
