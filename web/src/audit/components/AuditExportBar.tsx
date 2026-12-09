import { useState } from "react";
import { ApiError } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { failureMessage } from "../../streams/failure";
import { exportAudit } from "../api";
import { saveBlob } from "../download";
import type { AuditFilters } from "../filters";

const FILES = { csv: "audit-log.csv", json: "audit-log.ndjson" } as const;
const DEFAULT_MAX_ROWS = 50_000;

type ExportState =
  | { status: "idle" }
  | { status: "busy"; format: "csv" | "json" }
  | { status: "done"; truncated: boolean; maxRows: number }
  | { status: "failed"; message: string };

/**
 * Exports are fetched (not plain links) so the cap header can be read, then handed to the
 * browser as a file. JSON is newline-delimited (one object per line).
 */
export function AuditExportBar({ filters }: { filters: AuditFilters }) {
  const { api } = useAuth();
  const [state, setState] = useState<ExportState>({ status: "idle" });

  const run = async (format: "csv" | "json") => {
    setState({ status: "busy", format });
    try {
      const { blob, headers } = await exportAudit(api, filters, format);
      saveBlob(blob, FILES[format]);
      setState({
        status: "done",
        truncated: headers.get("x-audit-export-truncated") === "true",
        maxRows: Number(headers.get("x-audit-export-max-rows")) || DEFAULT_MAX_ROWS,
      });
    } catch (error) {
      const message = failureMessage(error) ?? "Export failed.";
      setState({
        status: "failed",
        message:
          error instanceof ApiError && error.status === 400
            ? `${message} (check the filters)`
            : message,
      });
    }
  };

  const busy = state.status === "busy";
  return (
    <div className="audit-export">
      <span className="hint">Export the current filters:</span>
      <button type="button" className="btn" disabled={busy} onClick={() => void run("csv")}>
        {state.status === "busy" && state.format === "csv" ? "Exporting…" : "Export CSV"}
      </button>
      <button type="button" className="btn" disabled={busy} onClick={() => void run("json")}>
        {state.status === "busy" && state.format === "json" ? "Exporting…" : "Export JSON (NDJSON)"}
      </button>
      <div role="status">
        {state.status === "done" && state.truncated ? (
          <p className="banner banner-warn">
            This export was capped at {state.maxRows.toLocaleString("en-US")} rows. Narrow the
            filters (for example with a date range) to get the rest.
          </p>
        ) : null}
        {state.status === "done" && !state.truncated ? (
          <span className="hint">Export downloaded.</span>
        ) : null}
      </div>
      {state.status === "failed" ? (
        <p className="banner banner-error" role="alert">
          {state.message}
        </p>
      ) : null}
    </div>
  );
}
