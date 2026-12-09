import { Link } from "react-router-dom";

/**
 * Friendly state for a 404 on a stream: the API answers the same for deleted streams and for
 * revoked, declined or expired shares, so the text covers both without picking one.
 */
export function StreamUnavailable() {
  return (
    <section aria-label="Stream unavailable">
      <h2>No longer shared</h2>
      <p className="banner banner-warn" role="status">
        This stream is no longer shared with you. The owner may have revoked your access, the invite
        may have expired, or the stream may have been deleted.
      </p>
      <p>
        <Link to="/shared">Back to Shared with me</Link> · <Link to="/streams">All streams</Link>
      </p>
    </section>
  );
}
