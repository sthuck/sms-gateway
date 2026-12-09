import type { AiOptout } from "../../api/types";
import { AiOptoutRow } from "./AiOptoutRow";

function EmptyState() {
  return (
    <p className="hint">
      No sender opt-outs yet. Messages from any sender can be sent to AI classification.
    </p>
  );
}

export function AiOptoutList({ optouts }: { optouts: AiOptout[] }) {
  if (optouts.length === 0) return <EmptyState />;
  return (
    <ul className="incoming-list">
      {optouts.map((optout) => (
        <AiOptoutRow key={optout.id} optout={optout} />
      ))}
    </ul>
  );
}
