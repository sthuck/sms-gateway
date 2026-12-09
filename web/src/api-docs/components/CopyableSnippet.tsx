import { useId, useState } from "react";

type Props = {
  /** Short name, used for the accessible label of the code and the copy button. */
  label: string;
  code: string;
};

/** A code block with a Copy button. The clipboard call is in the click handler, not an effect. */
export function CopyableSnippet({ label, code }: Props) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const statusId = useId();

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  };

  return (
    <figure className="snippet">
      <figcaption className="snippet-head">
        <span className="snippet-label">{label}</span>
        <button
          type="button"
          className="btn"
          aria-label={`Copy ${label}`}
          aria-describedby={statusId}
          onClick={() => void copy()}
        >
          {status === "copied" ? "Copied" : "Copy"}
        </button>
      </figcaption>
      <pre className="snippet-code" tabIndex={0} aria-label={label}>
        <code>{code}</code>
      </pre>
      <span id={statusId} className="sr-only" role="status">
        {status === "copied" ? `${label} copied to clipboard` : null}
        {status === "failed" ? "Copy failed. Select the text and copy it manually." : null}
      </span>
    </figure>
  );
}
