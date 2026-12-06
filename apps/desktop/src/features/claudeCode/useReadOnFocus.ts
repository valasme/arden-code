import { useEffect } from "react";

/**
 * Reads again each time the window gets the focus back: the person may have edited a file in
 * their own editor (ADR 0079). The Claude Code page has no file watcher.
 */
export function useReadOnFocus(refetch: () => Promise<unknown>) {
  useEffect(() => {
    const readAgain = () => {
      void refetch();
    };
    globalThis.addEventListener("focus", readAgain);
    return () => {
      globalThis.removeEventListener("focus", readAgain);
    };
  }, [refetch]);
}
