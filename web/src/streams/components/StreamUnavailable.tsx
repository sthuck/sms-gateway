import { Link } from "react-router-dom";

type Props = {
  /**
   * `shared`: we know this is a share the caller had (mid-scroll in the shared view).
   * `unknown`: a bare 404, which the API sends alike for deleted streams and for revoked,
   * declined or expired shares, so the text must not claim either.
   */
  variant: "shared" | "unknown";
};

export function StreamUnavailable({ variant }: Props) {
  if (variant === "shared") {
    return (
      <section aria-label="Stream unavailable">
        <h2>No longer shared</h2>
        <p className="banner banner-warn" role="status">
          This stream is no longer shared with you. The owner may have revoked your access, the
          invite may have expired, or the stream may have been deleted.
        </p>
        <p>
          <Link to="/shared">Back to Shared with me</Link> · <Link to="/streams">All streams</Link>
        </p>
      </section>
    );
  }
  return (
    <section aria-label="Stream unavailable">
      <h2>Stream not found</h2>
      <p className="banner banner-warn" role="status">
        This stream doesn&apos;t exist, or it is no longer shared with you. If it was shared with
        you, the owner may have revoked your access or the invite may have expired.
      </p>
      <p>
        <Link to="/shared">Shared with me</Link> · <Link to="/streams">All streams</Link>
      </p>
    </section>
  );
}
