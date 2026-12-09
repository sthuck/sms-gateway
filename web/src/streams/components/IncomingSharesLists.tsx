import type { IncomingShare } from "../../api/types";
import { IncomingInviteRow } from "./IncomingInviteRow";
import { IncomingShareRow } from "./IncomingShareRow";

export function PendingInvitesList({ invites }: { invites: IncomingShare[] }) {
  return (
    <section aria-labelledby="pending-invites-heading">
      <h2 id="pending-invites-heading">Pending invites</h2>
      {invites.length === 0 ? (
        <p className="hint">No pending invites.</p>
      ) : (
        <ul className="incoming-list">
          {invites.map((share) => (
            <IncomingInviteRow key={share.id} share={share} />
          ))}
        </ul>
      )}
    </section>
  );
}

export function AcceptedSharesList({ shares }: { shares: IncomingShare[] }) {
  return (
    <section aria-labelledby="accepted-shares-heading">
      <h2 id="accepted-shares-heading">Shared with you</h2>
      {shares.length === 0 ? (
        <p className="hint">No streams have been shared with you yet.</p>
      ) : (
        <ul className="incoming-list">
          {shares.map((share) => (
            <IncomingShareRow key={share.id} share={share} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** Pending invites past their expiry: shown for context, with nothing to click. */
export function ExpiredInvitesList({ invites }: { invites: IncomingShare[] }) {
  if (invites.length === 0) return null;
  return (
    <section aria-labelledby="expired-invites-heading">
      <h2 id="expired-invites-heading">Expired invites</h2>
      <ul className="incoming-list">
        {invites.map((share) => (
          <li key={share.id} className="incoming-row">
            <div className="incoming-info">
              <strong>{share.stream_name}</strong>
              <span className="hint">Expired invite. Ask the owner to invite you again.</span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
