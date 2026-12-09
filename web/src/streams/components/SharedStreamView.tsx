import { Link } from "react-router-dom";
import type { SharedStream, StreamMessageList } from "../../api/types";
import { ownerLabel } from "../incoming";
import { StreamMessagesSection } from "./StreamMessagesSection";

type Props = { stream: SharedStream; messages: StreamMessageList };

/** Read-only view of a stream shared with the caller: no rules, edit, delete or sharing. */
export function SharedStreamView({ stream, messages }: Props) {
  return (
    <main className="page">
      <p>
        <Link to="/shared">Shared with me</Link>
      </p>
      <h1>{stream.name}</h1>
      <p className="banner banner-ok" role="note">
        Shared by {ownerLabel(stream.owner)} — read-only
      </p>
      <StreamMessagesSection streamId={stream.id} firstPage={messages} shared />
    </main>
  );
}
