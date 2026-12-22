import { type RefObject, useLayoutEffect } from "react";

import { slide } from "@/lib/slide";
import { useDraftsStore } from "@/state/drafts";

/** How the welcome state's message box was as it left the page: where, and what it had selected. */
interface Left {
  readonly place: DOMRect;
  readonly selection: readonly [start: number, end: number];
}

/** Only while the page changes, so a box finds the one it takes the place of, and no older one. */
let left: Left | null = null;

/**
 * Makes a message box ready to be written in as it comes: it has the focus, with the cursor at the
 * end of its draft. The box of a session just started from the welcome state takes over from the
 * one there instead: it travels from that one's place to its own, with the cursor where it was
 * (ADR 0110). What was written in the welcome state is in the session's draft by then.
 */
export function useMessageBoxTravel(
  draft: string,
  onWelcome: boolean,
  area: RefObject<HTMLElement | null>,
  box: RefObject<HTMLTextAreaElement | null>,
) {
  useLayoutEffect(() => {
    const moves = area.current;
    const field = box.current;
    if (!moves || !field) return undefined;
    const { starting, taken } = useDraftsStore.getState();
    const from = !onWelcome && starting === draft ? left : null;
    const end = field.value.length;
    field.focus();
    field.setSelectionRange(...(from?.selection ?? ([end, end] as const)));
    if (from) {
      const place = moves.getBoundingClientRect();
      void slide(moves, {
        x: (place.left + place.right - from.place.left - from.place.right) / 2,
        y: place.top - from.place.top,
      });
    }
    if (!onWelcome) {
      taken(draft);
      return undefined;
    }
    // The browser still has the box in its place as React takes it away.
    return () => {
      left = {
        place: moves.getBoundingClientRect(),
        selection: [field.selectionStart, field.selectionEnd],
      };
      queueMicrotask(() => {
        left = null;
      });
    };
    // Only as the box comes and goes: at its end the welcome state's box holds a session's draft.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
