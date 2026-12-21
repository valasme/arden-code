import type { RouterHistory } from "@tanstack/react-router";
import { z } from "zod";

/** Where the count is kept over a reload, which keeps the browser's history too. */
const STORED = "arden-last-entry";

const storedEntry = z.object({ key: z.string(), last: z.number().int() });

const lastEntries = new WeakMap<RouterHistory, number>();

/** The number of the last entry when the page was last at `key`, if this is a reload of it. */
function storedLast(key: string | undefined): number | undefined {
  const text = sessionStorage.getItem(STORED);
  if (text === null) return undefined;
  const stored = storedEntry.safeParse(JSON.parse(text));
  return stored.success && stored.data.key === key ? stored.data.last : undefined;
}

/**
 * Counts the pages of a history as they are opened, so Forward knows whether there is one after the
 * current page (#399). The browser's own count stops growing at its limit, 50 entries, while the
 * router goes on numbering them.
 */
export function countEntries(history: RouterHistory) {
  const keep = (last: number) => {
    lastEntries.set(history, last);
    sessionStorage.setItem(STORED, JSON.stringify({ key: history.location.state.__TSR_key, last }));
  };
  keep(storedLast(history.location.state.__TSR_key) ?? history.length - 1);
  history.subscribe(({ location, action }) => {
    // A new page drops every page after the one it was opened from.
    keep(action.type === "PUSH" ? location.state.__TSR_index : lastEntry(history));
  });
}

/** The number of the last page in a history, counted from 0. */
export const lastEntry = (history: RouterHistory) => lastEntries.get(history) ?? history.length - 1;
