import { useRevalidator } from "react-router-dom";
import type { StreamMessageList } from "../../api/types";
import { useEndOfListRef } from "../use-end-of-list";
import { useStreamMessages } from "../use-stream-messages";
import { StreamMessageRow } from "./StreamMessageRow";
import { StreamUnavailable } from "./StreamUnavailable";

type Props = {
  streamId: string;
  firstPage: StreamMessageList;
  /** Read-only shared view: loads on scroll and shows "no longer shared" on a 404. */
  shared?: boolean;
};

export function StreamMessagesSection({ streamId, firstPage, shared = false }: Props) {
  const { messages, hasMore, loadingMore, loadFailure, loadMore } = useStreamMessages(
    streamId,
    firstPage,
  );
  const revalidator = useRevalidator();
  // After a failed load the sentinel is detached: retrying is the explicit button's job, or the
  // end-of-list observer would hit the same failure again while the sentinel stays in view.
  const endOfList = useEndOfListRef(loadMore);

  if (shared && loadFailure?.status === 404) return <StreamUnavailable variant="shared" />;

  return (
    <section aria-label="Member messages">
      <div className="section-head">
        <h2>Messages</h2>
        <button
          type="button"
          className="btn"
          disabled={revalidator.state !== "idle"}
          onClick={() => void revalidator.revalidate()}
        >
          Refresh
        </button>
      </div>
      {messages.length === 0 ? <p className="hint">No messages in this stream yet.</p> : null}
      {messages.length > 0 ? (
        <ul className="message-list">
          {messages.map((message) => (
            <StreamMessageRow key={message.id} message={message} showMatch={!shared} />
          ))}
        </ul>
      ) : null}
      {loadFailure ? (
        <p className="banner banner-error" role="alert">
          {loadFailure.message}
        </p>
      ) : null}
      {hasMore ? (
        <p ref={shared && !loadFailure ? endOfList : undefined}>
          <button type="button" className="btn" disabled={loadingMore} onClick={loadMore}>
            {loadingMore ? "Loading…" : "Load more"}
          </button>
        </p>
      ) : null}
    </section>
  );
}
