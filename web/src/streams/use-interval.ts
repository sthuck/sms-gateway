import { useEffect } from "react";

/** Run `callback` every `delayMs`; `null` pauses. The only effect polling needs. */
export function useInterval(callback: () => void, delayMs: number | null): void {
  useEffect(() => {
    if (delayMs === null) return;
    const id = setInterval(callback, delayMs);
    return () => clearInterval(id);
  }, [callback, delayMs]);
}
