import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { focusableWithin, wrappedFocusIndex } from "../dialog-focus";

type Props = {
  title: string;
  onClose: () => void;
  children: ReactNode;
};

/** A modal dialog: labelled, closes on Escape or backdrop click, and keeps Tab inside. */
export function ShareDialog({ title, onClose, children }: Props) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab" || !dialogRef.current) return;
    const focusable = focusableWithin(dialogRef.current);
    const active = focusable.indexOf(document.activeElement as HTMLElement);
    const target = wrappedFocusIndex(focusable.length, active, event.shiftKey);
    if (target === null) return;
    event.preventDefault();
    focusable[target]?.focus();
  };

  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={onKeyDown}
      >
        <div className="dialog-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="btn btn-text" onClick={onClose}>
            Close
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
