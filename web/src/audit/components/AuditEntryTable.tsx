import type { AuditEntry } from "../../api/types";
import { AuditEntryRow } from "./AuditEntryRow";

export function AuditEntryTable({ entries }: { entries: AuditEntry[] }) {
  return (
    <table className="data-table audit-table">
      <caption className="sr-only">Audit log entries, newest first</caption>
      <thead>
        <tr>
          <th scope="col">When</th>
          <th scope="col">Action</th>
          <th scope="col">Done by</th>
          <th scope="col">Target</th>
          <th scope="col">Client</th>
          <th scope="col">
            <span className="sr-only">Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {entries.map((entry) => (
          <AuditEntryRow key={entry.id} entry={entry} />
        ))}
      </tbody>
    </table>
  );
}
