import type { Entry } from "@/ipc/bindings";

/** From the most serious to the least. */
export const levels = ["error", "warn", "info", "debug", "trace"] as const;

export type LogLevelName = (typeof levels)[number];

export interface LogFilter {
  /** Shows this level and everything more serious; `all` shows every level. */
  level: LogLevelName | "all";
  /** One source, or `all`. */
  source: string;
  /** Words that must all be in the entry's message, source or code. */
  text: string;
}

export const noFilter: LogFilter = { level: "all", source: "all", text: "" };

/** The level's name when it is one of the known ones. */
export const levelNameOf = (level: string): LogLevelName | undefined =>
  levels.find((name) => name === level);

const rank = (level: string): number => {
  const position = levels.findIndex((name) => name === level);
  return position === -1 ? levels.length : position;
};

/** An entry with what the filters look at, worked out once when the entries are read (F-368). */
export interface IndexedEntry {
  entry: Entry;
  rank: number;
  /** Its message, source and code, in lower case, for the words typed. */
  words: string;
}

/** The entries with what the filters look at, to filter them as often as the person types. */
export function indexEntries(entries: readonly Entry[]): IndexedEntry[] {
  return entries.map((entry) => ({
    entry,
    rank: rank(entry.level),
    words: `${entry.message} ${entry.source} ${entry.code ?? ""}`.toLowerCase(),
  }));
}

/** The entries that pass the filter, in their order. */
export function filterEntries(index: readonly IndexedEntry[], filter: LogFilter): Entry[] {
  const words = filter.text.toLowerCase().split(/\s+/u).filter(Boolean);
  const limit = filter.level === "all" ? levels.length : rank(filter.level);

  const found: Entry[] = [];
  for (const indexed of index) {
    if (indexed.rank > limit) continue;
    if (filter.source !== "all" && indexed.entry.source !== filter.source) continue;
    if (words.every((word) => indexed.words.includes(word))) found.push(indexed.entry);
  }
  return found;
}

/** The sources that appear in the entries, sorted. */
export function sourcesOf(entries: readonly Entry[]): string[] {
  return [...new Set(entries.map((entry) => entry.source))].toSorted((a, b) => a.localeCompare(b));
}
