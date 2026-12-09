type Props = {
  gone: boolean;
  stalled: boolean;
  lastPollFailed: boolean;
  onResume: () => void;
};

/** Explains why backfill status stopped updating, or that the latest check failed. */
export function BackfillPollNotice({ gone, stalled, lastPollFailed, onResume }: Props) {
  if (gone) {
    return (
      <p className="banner banner-warn" role="status">
        This stream no longer exists. It may have been deleted elsewhere.
      </p>
    );
  }
  if (stalled) {
    return (
      <p className="banner banner-warn" role="status">
        Backfill is taking longer than expected, so automatic status updates stopped.{" "}
        <button type="button" className="btn btn-text" onClick={onResume}>
          Check again
        </button>
      </p>
    );
  }
  if (lastPollFailed) {
    return (
      <p className="hint" role="status">
        Could not refresh the backfill status; retrying.
      </p>
    );
  }
  return null;
}
