/** One start of the app: how long until its window showed, and until the page began to load. */
export interface StartTime {
  milliseconds: number;
  pageBeganAfter: number | undefined;
}

/** A round of the start-up check: a first start on new folders, then one on what it left. */
export interface StartRound {
  cold: StartTime;
  warm: StartTime;
}

export function median(values: number[]): number {
  if (values.length === 0) return Number.POSITIVE_INFINITY;
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[middle] ?? 0)
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/**
 * What the start-up check measures from its rounds (docs/performance.md). The gate takes the median
 * round: a start the machine slowed down (the virus scanner looks at every new file) does not fail
 * it, and one lucky start does not hide that the typical start is slow. The best start, what the app
 * can do, is kept alongside. The warm start's page share, from the page beginning to load to the
 * window being shown, is the part the app controls: the web engine's own start comes before it, and
 * on a slow CI runner that alone can take longer than the whole of a warm start's margin (ADR 0055).
 * Only the starts that logged when the page began have a page share; with none, it is past any
 * limit.
 */
export function summarizeStarts(rounds: StartRound[]) {
  const cold = rounds.map((round) => round.cold.milliseconds);
  const warm = rounds.map((round) => round.warm.milliseconds);
  const pageShares = rounds.flatMap(({ warm: { milliseconds, pageBeganAfter } }) =>
    pageBeganAfter === undefined ? [] : [milliseconds - pageBeganAfter],
  );
  return {
    coldStartMs: median(cold),
    warmStartMs: median(warm),
    warmStartPageMs: median(pageShares),
    bestColdStartMs: Math.min(...cold),
    bestWarmStartMs: Math.min(...warm),
    bestWarmStartPageMs: Math.min(...pageShares, Number.POSITIVE_INFINITY),
  };
}
