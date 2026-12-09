import { Link, useLoaderData } from "react-router-dom";
import { BackfillPollNotice } from "../streams/components/BackfillPollNotice";
import { DeleteStreamButton } from "../streams/components/DeleteStreamButton";
import { StreamMessagesSection } from "../streams/components/StreamMessagesSection";
import { StreamSummary } from "../streams/components/StreamSummary";
import type { StreamDetailData } from "../streams/loaders";
import { useStreamStatus } from "../streams/use-stream-status";

export function StreamDetailPage() {
  const { stream: loaded, messages } = useLoaderData() as StreamDetailData;
  const { stream, gone, stalled, lastPollFailed, resume } = useStreamStatus(loaded);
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
      <StreamMessagesSection streamId={stream.id} firstPage={messages} />
    </main>
  );
}
