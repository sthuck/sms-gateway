import { Link } from "react-router-dom";

/** Nav link with a badge for the invites that can still be accepted. */
export function SharedWithMeLink({ pendingInvites }: { pendingInvites: number | null }) {
  const count = pendingInvites ?? 0;
  return (
    <Link to="/shared">
      Shared with me
      {count > 0 ? (
        <>
          <span className="nav-badge" aria-hidden="true">
            {count}
          </span>
          <span className="sr-only">
            {" "}
            ({count} pending {count === 1 ? "invite" : "invites"})
          </span>
        </>
      ) : null}
    </Link>
  );
}
