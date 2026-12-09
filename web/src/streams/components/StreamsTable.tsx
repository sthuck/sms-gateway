import { Link } from "react-router-dom";
import type { AnyStream } from "../../api/types";
import { ownerLabel } from "../incoming";
import { BackfillStatusBadge } from "./BackfillStatusBadge";

function StreamRow({ stream }: { stream: AnyStream }) {
  return (
    <tr>
      <td>
        <Link to={`/streams/${stream.id}`}>{stream.name}</Link>
        {stream.shared ? (
          <span className="shared-by hint">Shared by {ownerLabel(stream.owner)}</span>
        ) : null}
      </td>
      <td>{stream.shared ? "—" : stream.mode}</td>
      <td>{stream.shared ? "—" : <BackfillStatusBadge status={stream.backfill_status} />}</td>
    </tr>
  );
}

export function StreamsTable({ streams }: { streams: AnyStream[] }) {
  return (
    <table className="data-table">
      <thead>
        <tr>
          <th scope="col">Name</th>
          <th scope="col">Mode</th>
          <th scope="col">Backfill</th>
        </tr>
      </thead>
      <tbody>
        {streams.map((stream) => (
          <StreamRow key={stream.id} stream={stream} />
        ))}
      </tbody>
    </table>
  );
}
