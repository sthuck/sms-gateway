import { useLoaderData, useSearchParams } from "react-router-dom";
import { AuditExportBar } from "../audit/components/AuditExportBar";
import { AuditFailureNotice } from "../audit/components/AuditFailureNotice";
import { AuditFilterForm } from "../audit/components/AuditFilterForm";
import { AuditResults } from "../audit/components/AuditResults";
import type { AuditData } from "../audit/loaders";

export function AuditPage() {
  const { filters, result } = useLoaderData() as AuditData;
  const [search] = useSearchParams();
  return (
    <main className="page wide audit-page">
      <h1>Audit log</h1>
      <p className="lede">
        What happened on your account, newest first: sign-ins, tokens, shares, device pairing and
        stream reads. IP and browser details are hidden for actions by people you shared with.
      </p>
      {/* Remount the inputs when the URL changes so they always show the applied filters. */}
      <AuditFilterForm
        key={search.toString()}
        filters={filters}
        errors={result.ok ? [] : result.errors}
      />
      <AuditExportBar filters={filters} />
      {result.ok ? (
        <AuditResults key={search.toString()} firstPage={result.data} filters={filters} />
      ) : (
        <AuditFailureNotice failure={result} />
      )}
    </main>
  );
}
