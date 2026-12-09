import { Link, useLoaderData } from "react-router-dom";
import { StreamsTable } from "../streams/components/StreamsTable";
import type { StreamsListData } from "../streams/loaders";

export function StreamsListPage() {
  const { streams } = useLoaderData() as StreamsListData;
  return (
    <main className="page">
      <h1>Streams</h1>
      <p className="lede">
        Rule-based views over your messages. <Link to="/streams/new">New stream</Link>
      </p>
      {streams.length === 0 ? (
        <p className="hint">No streams yet.</p>
      ) : (
        <StreamsTable streams={streams} />
      )}
    </main>
  );
}
