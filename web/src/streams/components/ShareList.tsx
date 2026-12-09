import type { StreamShare } from "../../api/types";
import { useNow } from "../use-now";
import { ShareRow } from "./ShareRow";

type Props = { shares: StreamShare[]; streamName: string };

export function ShareList({ shares, streamName }: Props) {
  const now = useNow();
  if (shares.length === 0) return <p className="hint">Not shared with anyone yet.</p>;
  return (
    <table className="data-table share-table">
      <caption className="sr-only">People this stream is shared with</caption>
      <thead>
        <tr>
          <th scope="col">Email</th>
          <th scope="col">Status</th>
          <th scope="col">Last viewed</th>
          <th scope="col">
            <span className="sr-only">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {shares.map((share) => (
          <ShareRow key={share.id} share={share} streamName={streamName} now={now} />
        ))}
      </tbody>
    </table>
  );
}
