import { useFetcher } from "react-router-dom";
import type { Stream } from "../../api/types";
import type { StreamActionFailure } from "../loaders";

export function DeleteStreamButton({ stream }: { stream: Stream }) {
  const fetcher = useFetcher<StreamActionFailure>();
  const deleting = fetcher.state !== "idle";

  const onDelete = () => {
    if (!window.confirm(`Delete "${stream.name}"? Its message memberships will be removed.`)) {
      return;
    }
    fetcher.submit(
      { intent: "delete" },
      {
        method: "delete",
        encType: "application/json",
        action: `/streams/${encodeURIComponent(stream.id)}`,
      },
    );
  };

  return (
    <>
      <button type="button" className="btn btn-danger" disabled={deleting} onClick={onDelete}>
        {deleting ? "Deleting…" : "Delete"}
      </button>
      {fetcher.data?.error ? (
        <p className="banner banner-error" role="alert">
          {fetcher.data.error}
        </p>
      ) : null}
    </>
  );
}
