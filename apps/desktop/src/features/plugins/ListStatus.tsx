/** What a plugins tab's status says in each state of its list. */
export interface ListWords {
  reading: string;
  none: string;
  noMatch: string;
  count: (count: number) => string;
}

/**
 * What a plugins tab shows, in a status that is there all along, so a screen reader hears it change
 * as the tab reads and as the search filters (#304): on screen when there is no list, and only to a
 * screen reader beside one. It comes after its list, so that it is seen once the last row has closed.
 */
export function ListStatus({
  total,
  shown,
  words,
}: {
  /** How many there are before the search filters them; none while they are read. */
  total: number | undefined;
  /** How many the list shows. */
  shown: number;
  words: ListWords;
}) {
  const said =
    total === undefined
      ? words.reading
      : total === 0
        ? words.none
        : shown === 0
          ? words.noMatch
          : words.count(shown);
  return (
    <p
      role="status"
      className={shown > 0 ? "sr-only" : "text-sm text-muted-foreground peer-not-empty:sr-only"}
    >
      {said}
    </p>
  );
}
