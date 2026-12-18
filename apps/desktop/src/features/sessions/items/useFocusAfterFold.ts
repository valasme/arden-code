import { type FocusEvent, useLayoutEffect, useRef } from "react";

import { focusIsFree } from "@/lib/focusBack";

/**
 * Where the focus goes when a card the person answered folds to its line (F-184): the controls
 * that had it are gone, so the line that says what was decided takes it, and is read out. A
 * focus that was elsewhere stays there. `card` goes on the card, `line` on the folded line.
 */
export function useFocusAfterFold(folded: boolean) {
  const inside = useRef(false);
  const line = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!folded) return;
    if (inside.current && focusIsFree()) line.current?.focus();
    inside.current = false;
  }, [folded]);

  return {
    card: {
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
