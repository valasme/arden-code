import { type FocusEvent, useLayoutEffect, useRef } from "react";

import { focusIsFree } from "./focusBack";

/** What of a row takes the focus: its first control that is not a link, or else its link. */
function controlOf(row: Element | undefined) {
  const controls = [
    ...(row?.querySelectorAll<HTMLElement>("button, a[href], [tabindex='0']") ?? []),
  ].filter((control) => !control.matches(":disabled, [aria-disabled=true]"));
  return controls.find((control) => !control.matches("a")) ?? controls[0];
}

/**
 * Moves the focus on when the row that had it leaves its list (ADR 0110), as the sidebar does: to
 * the row that takes its place, or else the one before, or else to what `elsewhere` finds. Only when
 * the focus is on that row or on nothing: a question about the row that is closing has let it go too.
 *
 * `rows` has the key of every row, and `shown` those that are drawn, in order: a row the search
 * hides has not left. Spread what it returns on the list, whose rows name their key in `data-row`.
 */
export function useRowFocus(
  rows: readonly string[],
  shown: readonly string[],
  elsewhere: (list: HTMLElement) => HTMLElement | null | undefined,
) {
  const list = useRef<HTMLUListElement>(null);
  const focused = useRef<string>(undefined);
  const before = useRef(shown);

  useLayoutEffect(() => {
    const were = before.current;
    before.current = shown;
    const left = focused.current;
    if (!list.current || left === undefined || rows.includes(left)) return;
    focused.current = undefined;
    if (!focusIsFree() && document.activeElement?.closest("[inert]") === null) return;

    const drawn = new Map(
      [...list.current.children].map((row) => [row.getAttribute("data-row"), row]),
    );
    const place = were.indexOf(left);
    const next = [...were.slice(place + 1), ...were.slice(0, place).toReversed()]
      .filter((key) => shown.includes(key))
      .map((key) => controlOf(drawn.get(key)))
      .find((control) => control !== undefined);
    (next ?? elsewhere(list.current))?.focus();
  });

  return {
    ref: list,
    onFocus: (event: FocusEvent<HTMLElement>) => {
      // React hands on the focus of a dialog a row opened too, which is not in the list.
      const row = [...event.currentTarget.children].find((each) => each.contains(event.target));
      if (row) focused.current = row.getAttribute("data-row") ?? undefined;
    },
  };
}
