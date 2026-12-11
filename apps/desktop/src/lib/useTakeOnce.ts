import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useEffectEvent, useRef } from "react";

import { logger } from "./logger";

/**
 * Asks Rust once for something that waited for the page, such as a notice found while starting, and
 * hands it to `handle`. Asking takes it on the Rust side, so it is asked once per mounted component
 * even when React runs the effect, undoes it and runs it again (Strict Mode does): the answer goes to
 * the effect that is current when it arrives. One that arrives after the component has gone is
 * dropped. Outside Tauri, such as in a browser during development, nothing is asked.
 */
export function useTakeOnce<T>(take: () => Promise<T>, handle: (taken: T) => void): void {
  const taking = useRef<Promise<T> | null>(null);
  const ask = useEffectEvent(take);
  const handleTaken = useEffectEvent(handle);

  useEffect(() => {
    if (!isTauri()) return undefined;
    let active = true;
    taking.current ??= ask();
    taking.current.then(
      (taken) => {
        if (active) handleTaken(taken);
      },
      () => {
        // Nothing waits on it: what was waiting stays unseen, and the log says why.
        if (active) logger.warn("startup", "what waited for the page could not be read");
      },
    );
    return () => {
      active = false;
    };
  }, []);
}
