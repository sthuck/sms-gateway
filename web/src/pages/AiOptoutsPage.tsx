import { useLoaderData, useRevalidator } from "react-router-dom";
import { AiOptoutForm } from "../ai-optouts/components/AiOptoutForm";
import { AiOptoutList } from "../ai-optouts/components/AiOptoutList";
import type { AiOptoutsData } from "../ai-optouts/loaders";

export function AiOptoutsPage() {
  const { optouts } = useLoaderData() as AiOptoutsData;
  const revalidator = useRevalidator();

  return (
    <main className="page">
      <h1>AI opt-outs</h1>
      <p className="lede">
        Messages from these senders are never sent to AI classification. Rules and streams are
        unaffected.
      </p>
      <section aria-labelledby="add-optout-heading">
        <h2 id="add-optout-heading">Add a sender</h2>
        <AiOptoutForm />
      </section>
      <section aria-labelledby="optouts-heading">
        <h2 id="optouts-heading">Opted-out senders</h2>
        {optouts.ok ? (
          <AiOptoutList optouts={optouts.data} />
        ) : (
          <>
            <p className="banner banner-error" role="alert">
              Could not load opt-outs: {optouts.message}
            </p>
            <button
              type="button"
              className="btn"
              disabled={revalidator.state !== "idle"}
              onClick={() => void revalidator.revalidate()}
            >
              Try again
            </button>
          </>
        )}
      </section>
    </main>
  );
}
