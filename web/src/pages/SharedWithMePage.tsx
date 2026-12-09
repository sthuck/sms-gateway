import { useLoaderData } from "react-router-dom";
import {
  AcceptedSharesList,
  ExpiredInvitesList,
  PendingInvitesList,
} from "../streams/components/IncomingSharesLists";
import { acceptedShares, expiredInvites, pendingInvites } from "../streams/incoming";
import type { SharedWithMeData } from "../streams/incoming-loaders";
import { useNow } from "../streams/use-now";

export function SharedWithMePage() {
  const { incoming } = useLoaderData() as SharedWithMeData;
  const now = useNow();

  if (!incoming.ok) {
    return (
      <main className="page">
        <h1>Shared with me</h1>
        <p className="banner banner-error" role="alert">
          Could not load shared streams: {incoming.message}
        </p>
      </main>
    );
  }

  const invites = pendingInvites(incoming.data, now);
  const accepted = acceptedShares(incoming.data);
  return (
    <main className="page">
      <h1>Shared with me</h1>
      <p className="lede">
        Streams other people shared with you. You can read their messages, but not change them.
      </p>
      <p className="sr-only" role="status">
        {invites.length} pending {invites.length === 1 ? "invite" : "invites"}, {accepted.length}{" "}
        shared {accepted.length === 1 ? "stream" : "streams"}
      </p>
      <PendingInvitesList invites={invites} />
      <AcceptedSharesList shares={accepted} />
      <ExpiredInvitesList invites={expiredInvites(incoming.data, now)} />
    </main>
  );
}
