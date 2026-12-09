import { useRef, useState } from "react";
import { previewKey, type StreamDraft } from "./stream-body";

/**
 * Draft state whose edits are applied to the latest draft, not the one captured at render, so
 * two edits batched into one render both land. Edits that change the preview request notify
 * `onPreviewChange`, which keeps preview scheduling in one place.
 */
export function useStreamDraft(
  initial: () => StreamDraft,
  onPreviewChange: (draft: StreamDraft) => void,
) {
  const [draft, setDraft] = useState(initial);
  const latest = useRef(draft);

  const edit = (
    change: Partial<StreamDraft> | ((previous: StreamDraft) => Partial<StreamDraft>),
  ) => {
    const previous = latest.current;
    const next = { ...previous, ...(typeof change === "function" ? change(previous) : change) };
    latest.current = next;
    setDraft(next);
    if (previewKey(previous) !== previewKey(next)) onPreviewChange(next);
  };

  return [draft, edit] as const;
}
