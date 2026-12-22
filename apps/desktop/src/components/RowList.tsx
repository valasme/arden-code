import { AnimatePresence, useIsPresent } from "motion/react";
import * as m from "motion/react-m";
import { type ReactNode, useState } from "react";

import { pageRow } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useHasChanged } from "@/lib/useHasChanged";
import { useRowFocus } from "@/lib/useRowFocus";

/** With more rows than this, none moves: one of hundreds says little by moving. */
const MOST_THAT_MOVE = 200;

const everyRow = () => true;

/**
 * A list on a page whose rows show what changed in it (ADR 0110): one that comes opens in place, one
 * that leaves closes and is out of reach at once, and one that changes places slides there. What the
 * person does to the view of it, searching or sorting, moves nothing, nor does a read that finds the
 * same. Drawn once its rows have been read, it does not bring them in either.
 */
export function RowList<Row>({
  label,
  rows,
  keyOf,
  shows = everyRow,
  sort,
  whenGone = pageTitle,
  inPane = false,
  children,
}: {
  label: string;
  /** Every row there is, also those the search hides, or a row it hides would seem to leave. */
  rows: readonly Row[];
  keyOf: (row: Row) => string;
  /** Whether the search lets a row show. */
  shows?: (row: Row) => boolean;
  /** How the person has the rows sorted, when they can choose. */
  sort?: string | undefined;
  /** What gets the focus when the row that had it was the last: the page's title, by default. */
  whenGone?: (list: HTMLElement) => HTMLElement | null | undefined;
  /** In a pane at the window's side, where rows reach its edges and have no lines between them. */
  inPane?: boolean;
  children: (row: Row) => ReactNode;
}) {
  const listed = rows.map((row) => ({ row, id: keyOf(row), shown: shows(row) }));
  const ids = listed.map(({ id }) => id);
  const moves = useMoves(ids, sort);
  const focus = useRowFocus(
    ids,
    listed.filter(({ shown }) => shown).map(({ id }) => id),
    whenGone,
  );
  const still = rows.length > MOST_THAT_MOVE;
  // Motion looks at every row on every read, which thousands of them would feel. A list that is that
  // long from the start does without; one that grows keeps its rows, and what is open in them.
  const [plain] = useState(still);
  const drawn = listed.map(({ row, id, shown }) => {
    const content = inPane ? (
      children(row)
    ) : (
      <div className="border-border px-4 py-3 group-not-last/row:border-b">{children(row)}</div>
    );
    if (!plain) {
      return (
        <MovingRow key={id} id={id} shown={shown} moves={moves} still={still}>
          {content}
        </MovingRow>
      );
    }
    return shown ? (
      <li key={id} data-row={id} className="group/row">
        {content}
      </li>
    ) : null;
  });

  return (
    <ul
      {...focus}
      aria-label={label}
      className={cn("peer empty:hidden", inPane ? "py-1" : "rounded-lg border border-border")}
    >
      {plain ? drawn : <AnimatePresence initial={false}>{drawn}</AnimatePresence>}
    </ul>
  );
}

/** The title of the page a list is on, where the focus goes when no row is left. */
const pageTitle = (list: HTMLElement) => list.closest("main")?.querySelector<HTMLElement>("h1");

/**
 * How often rows that stayed have changed places, but by the person's own sort: Motion looks where
 * the rows stand only when this changes.
 */
function useMoves(ids: readonly string[], sort: string | undefined): number {
  const [last, setLast] = useState({ ids, sort, moves: 0 });
  if (last.sort === sort && sameInOrder(last.ids, ids)) return last.moves;
  const moves = last.sort === sort && !staysInOrder(last.ids, ids) ? last.moves + 1 : last.moves;
  setLast({ ids, sort, moves });
  return moves;
}

const sameInOrder = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, place) => id === b[place]);

/** Whether the rows in both lists come in the same order. */
function staysInOrder(before: readonly string[], after: readonly string[]) {
  const [were, are] = [new Set(before), new Set(after)];
  return sameInOrder(
    before.filter((id) => are.has(id)),
    after.filter((id) => were.has(id)),
  );
}

function MovingRow({
  id,
  shown,
  moves,
  still,
  children,
}: {
  id: string;
  shown: boolean;
  moves: number;
  still: boolean;
  children: ReactNode;
}) {
  const present = useIsPresent();
  // A row the search hid is no newcomer when it shows again.
  const searched = useHasChanged(shown);
  if (!shown) return null;
  return (
    <m.li
      {...(still ? {} : pageRow)}
      {...(searched || still ? { initial: false } : {})}
      layoutDependency={moves}
      data-row={id}
      inert={!present}
      aria-hidden={present ? undefined : true}
      className="group/row"
    >
      {children}
    </m.li>
  );
}
