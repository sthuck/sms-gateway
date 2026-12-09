import { useSearchParams } from "react-router-dom";
import type { AuditEntryList } from "../../api/types";
import { hasActiveFilters, type AuditFilters } from "../filters";
import { useAuditPages } from "../use-audit-pages";
import { AuditEntryTable } from "./AuditEntryTable";

function EmptyState({ filtered }: { filtered: boolean }) {
  const [, setSearchParams] = useSearchParams();
  if (!filtered) {
    return <p className="hint">No audit entries yet. Actions on your account will appear here.</p>;
  }
  return (
    <p className="hint">
      No audit entries match these filters.{" "}
      <button type="button" className="btn btn-text" onClick={() => setSearchParams({})}>
        Clear filters
      </button>
    </p>
  );
}

export function AuditResults({
  firstPage,
  filters,
}: {
  firstPage: AuditEntryList;
  filters: AuditFilters;
}) {
  const { entries, hasMore, loadingMore, loadError, loadMore } = useAuditPages(firstPage, filters);
  if (entries.length === 0) return <EmptyState filtered={hasActiveFilters(filters)} />;
  return (
    <>
      <AuditEntryTable entries={entries} />
      {loadError ? (
        <p className="banner banner-error" role="alert">
          {loadError}
        </p>
      ) : null}
      {hasMore ? (
        <p>
          <button type="button" className="btn" disabled={loadingMore} onClick={loadMore}>
            {loadingMore ? "Loading…" : "Load more"}
          </button>
        </p>
      ) : (
        <p className="hint">End of the audit log.</p>
      )}
    </>
  );
}
