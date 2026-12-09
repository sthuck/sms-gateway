import { useNavigate, useSubmit } from "react-router-dom";
import type { Stream } from "../api/types";
import { buildCreateBody, buildPatchBody, type StreamDraft } from "./stream-body";

type JsonBody = Parameters<ReturnType<typeof useSubmit>>[0];

/** Submit a draft to the route action: POST when creating, PATCH with changed fields when editing. */
export function useSaveStream(stream: Stream | null): (draft: StreamDraft) => void {
  const submit = useSubmit();
  const navigate = useNavigate();

  return (draft) => {
    if (!stream) {
      submit(buildCreateBody(draft) as unknown as JsonBody, {
        method: "post",
        encType: "application/json",
      });
      return;
    }
    const patch = buildPatchBody(stream, draft);
    if (Object.keys(patch).length === 0) {
      void navigate(`/streams/${stream.id}`);
      return;
    }
    submit(patch as unknown as JsonBody, { method: "patch", encType: "application/json" });
  };
}
