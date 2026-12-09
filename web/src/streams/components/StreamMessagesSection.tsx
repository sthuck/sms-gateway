import { useRevalidator } from "react-router-dom";
import type { StreamMessageList } from "../../api/types";
import { useStreamMessages } from "../use-stream-messages";

type Props = { streamId: string; firstPage: StreamMessageList };

export function StreamMessagesSection({ streamId, firstPage }: Props) {
  const { messages, hasMore, loadingMore, loadError, loadMore } = useStreamMessages(
    streamId,
    firstPage,
  );
  const revalidator = useRevalidator();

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
            <li key={message.id} className="message-row">
              <div className="message-meta">
                <strong>{message.sender}</strong>
                <span>{new Date(message.received_at).toLocaleString()}</span>
                <span className="hint">matched by {message.matched_by}</span>
              </div>
              <p className="plain-body">{message.body}</p>
            </li>
          ))}
        </ul>
      ) : null}
      {loadError ? (
        <p className="banner banner-error" role="alert">
          {loadError}
        </p>
      ) : null}
      {hasMore ? (
        <p>
          <button type="button" className="btn" disabled={loadingMore} onClick={loadMore}>
            {loadingMore ? "Loading…" : "Load more"}
          </button>
        </p>
      ) : null}
    </section>
  );
}
