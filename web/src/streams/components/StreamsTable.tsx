import { Link } from "react-router-dom";
import type { Stream } from "../../api/types";
import { BackfillStatusBadge } from "./BackfillStatusBadge";

export function StreamsTable({ streams }: { streams: Stream[] }) {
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
          <tr key={stream.id}>
            <td>
              <Link to={`/streams/${stream.id}`}>{stream.name}</Link>
            </td>
            <td>{stream.mode}</td>
            <td>
              <BackfillStatusBadge status={stream.backfill_status} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
