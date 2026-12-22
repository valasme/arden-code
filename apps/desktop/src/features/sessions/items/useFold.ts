import { type FocusEvent, useCallback, useLayoutEffect, useRef } from "react";

import { focusIsFree } from "@/lib/focusBack";
import { settle } from "@/lib/settle";

/**
 * How a card the person answered folds to its line. The line starts as high as the card was and
 * settles to its own height (ADR 0110). The controls that had the focus are gone, so the line that
 * says what was decided takes it, and is read out (F-184); a focus that was elsewhere stays there.
 * `card` goes on the card, `line` on the folded line.
 */
export function useFold(folded: boolean) {
  const inside = useRef(false);
  const height = useRef<number | null>(null);
  const line = useRef<HTMLDivElement>(null);

  // The card is measured as it goes, while it is still on the page.
  const card = useCallback(
    (element: HTMLElement | null) => () => {
      height.current = element?.getBoundingClientRect().height ?? null;
    },
    [],
  );

  useLayoutEffect(() => {
    if (!folded) return;
    if (line.current && height.current !== null) settle(line.current, height.current);
    height.current = null;
    if (inside.current && focusIsFree()) line.current?.focus();
    inside.current = false;
  }, [folded]);

  return {
    card: {
      ref: card,
      onFocus: () => {
        inside.current = true;
      },
      onBlur: (event: FocusEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget)) inside.current = false;
      },
    },
    line: { ref: line, tabIndex: -1 },
  };
}
