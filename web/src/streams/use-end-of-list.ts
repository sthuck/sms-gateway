import { useCallback } from "react";

/**
 * Ref callback for a sentinel after the last list item; calls `onReachEnd` whenever it scrolls
 * into view. Without `IntersectionObserver` it does nothing, so keep a "Load more" button too.
 */
export function useEndOfListRef(onReachEnd: () => void) {
  return useCallback(
    (sentinel: HTMLElement | null) => {
      if (!sentinel || typeof IntersectionObserver === "undefined") return;
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) onReachEnd();
        },
        { rootMargin: "200px" },
      );
      observer.observe(sentinel);
      return () => observer.disconnect();
    },
    [onReachEnd],
  );
}
