import type { PreviewMatch } from "../../api/types";

export function PreviewMatchList({ matches }: { matches: PreviewMatch[] }) {
  if (matches.length === 0) {
    return <p className="hint">No recent messages match these conditions.</p>;
  }
  return (
    <table className="data-table preview-matches">
      <caption className="sr-only">Recent messages matching this draft</caption>
      <thead>
        <tr>
          <th scope="col">Sender</th>
          <th scope="col">Received</th>
          <th scope="col">Message</th>
          <th scope="col">Matched rule</th>
        </tr>
      </thead>
      <tbody>
        {matches.map((match) => (
          <tr key={match.message_id}>
            <td>{match.sender}</td>
            <td>{new Date(match.received_at).toLocaleString()}</td>
            <td className="preview-snippet">{match.body_snippet}</td>
            <td className="mono">{match.matched_rule ? match.matched_rule.type : "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
