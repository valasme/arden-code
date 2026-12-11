import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useEffectEvent } from "react";

import { reportFailure } from "./errorToasts";
import { logger } from "./logger";

interface Options {
  /** Whether to listen at all. On by default. */
  enabled?: boolean;
  /**
   * Whether the app cannot do without it, so the person is told when it cannot start: what it keeps
   * up to date would go stale without a word otherwise.
   */
  critical?: boolean;
}

/** How long to wait before each new try at starting a listener that could not start. */
const retryDelaysMs = [100, 400];

/**
 * Keeps a Tauri listener while the component is on screen, such as one for an event Rust sends:
 * `listen` starts it and resolves to the function that stops it. It starts once, with the newest
 * `listen` of the component; the callback that `listen` registers keeps the values it saw then, so
 * a callback that needs the component's current values reads them through `useEffectEvent`. A
 * listener that only finishes starting after the component has gone is stopped at once.
 *
 * A listener that could not start is tried again a couple of times, and each failure is logged.
 * Every try runs `listen` again, so a `listen` that reads the state it keeps up to date, after it
 * listens, reads it again on the try that works. Outside Tauri, such as in a browser during
 * development, nothing listens.
 */
export function useTauriListener(
  listen: () => Promise<() => void>,
  { enabled = true, critical = false }: Options = {},
): void {
  const start = useEffectEvent(listen);

  useEffect(() => {
    if (!isTauri() || !enabled) return undefined;
    let active = true;
    let stopListening: (() => void) | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const attempt = (tried: number) => {
      start().then(
        (unlisten) => {
          if (active) stopListening = unlisten;
          else unlisten();
        },
        (error: unknown) => {
          if (!active) return;
          const delay = retryDelaysMs[tried];
          if (delay !== undefined) {
            logger.warn("listener", `a listener could not start, trying again: ${String(error)}`);
            retry = setTimeout(() => {
              attempt(tried + 1);
            }, delay);
            return;
          }
          if (critical) reportFailure("A listener could not start", error);
          else logger.error("listener", `a listener could not start: ${String(error)}`);
        },
      );
    };
    attempt(0);

    return () => {
      active = false;
      clearTimeout(retry);
      stopListening?.();
    };
  }, [enabled, critical]);
}
