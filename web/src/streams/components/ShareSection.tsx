import { useRef, useState } from "react";
import type { Stream, StreamShare } from "../../api/types";
import type { FetchOutcome } from "../loaders";
import { ShareDialog } from "./ShareDialog";
import { ShareInviteForm } from "./ShareInviteForm";
import { ShareList } from "./ShareList";

type Props = { stream: Stream; shares: FetchOutcome<StreamShare[]> };

/** Owner-only sharing: the Share button, its dialog and the current share list. */
export function ShareSection({ stream, shares }: Props) {
  const [open, setOpen] = useState(false);
  const shareButton = useRef<HTMLButtonElement>(null);

  const close = () => {
    setOpen(false);
    shareButton.current?.focus();
  };

  return (
    <section aria-label="Sharing">
      <div className="section-head">
        <h2>Shared with</h2>
        <button type="button" className="btn" ref={shareButton} onClick={() => setOpen(true)}>
          Share
        </button>
      </div>
      {shares.ok ? (
        <ShareList shares={shares.data} streamName={stream.name} />
      ) : (
        <p className="banner banner-error" role="alert">
          Could not load shares: {shares.message}
        </p>
      )}
      {open ? (
        <ShareDialog title={`Share "${stream.name}"`} onClose={close}>
          <ShareInviteForm streamId={stream.id} onDone={close} />
        </ShareDialog>
      ) : null}
    </section>
  );
}
