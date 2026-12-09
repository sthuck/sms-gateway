import { Link } from "react-router-dom";
import type { OwnedDetailData } from "../loaders";
import { useStreamStatus } from "../use-stream-status";
import { BackfillPollNotice } from "./BackfillPollNotice";
import { DeleteStreamButton } from "./DeleteStreamButton";
import { ShareSection } from "./ShareSection";
import { StreamMessagesSection } from "./StreamMessagesSection";
import { StreamSummary } from "./StreamSummary";

export function OwnedStreamView({ data }: { data: OwnedDetailData }) {
  const { stream, gone, stalled, lastPollFailed, resume } = useStreamStatus(data.stream);
  return (
    <main className="page">
      <p>
        <Link to="/streams">All streams</Link>
      </p>
      <div className="section-head">
        <h1>{stream.name}</h1>
        <div className="actions">
          <Link className="btn" to={`/streams/${stream.id}/edit`}>
            Edit
          </Link>
          <DeleteStreamButton stream={stream} />
        </div>
      </div>
      <BackfillPollNotice
        gone={gone}
        stalled={stalled}
        lastPollFailed={lastPollFailed}
        onResume={resume}
      />
      <StreamSummary stream={stream} />
      {data.shares ? <ShareSection stream={stream} shares={data.shares} /> : null}
      <StreamMessagesSection streamId={stream.id} firstPage={data.messages} />
    </main>
  );
}
