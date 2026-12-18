import { useSyncExternalStore } from "react";

const minute = 60_000;
let now = Date.now();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (timer === undefined) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      for (const notify of listeners) notify();
    }, minute);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

/** For a component that shows no time now: it is not drawn again as the minutes pass. */
const stopped = () => () => undefined;

/**
 * The time now, to the minute, for text such as "5 min. ago". Every component that reads it shares
 * one clock, so a long list of rows does not keep a timer each. A component that shows no time
 * just now passes `showing: false`, and is not drawn again each minute (F-220).
 */
export function useMinuteClock(showing = true): Date {
  return new Date(useSyncExternalStore(showing ? subscribe : stopped, () => now));
}
