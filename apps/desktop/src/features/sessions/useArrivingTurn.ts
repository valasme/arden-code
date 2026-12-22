import { useCallback, useState } from "react";

import type { Turn } from "@/ipc/bindings";

/**
 * The turn that was added last while the session is open, until it is drawn: it comes in (ADR 0110).
 * What the session opened with does not, nor what is read from before it or scrolled back to. No
 * turns yet are none; a session still being read is `undefined`.
 */
export function useArrivingTurn(turns: readonly Turn[] | undefined) {
  const last = turns === undefined ? undefined : (turns.at(-1)?.id ?? null);
  const [seen, setSeen] = useState(last);
  const [arriving, setArriving] = useState<string | null>(null);
  if (last !== seen) {
    setSeen(last);
    // After a rewind the last turn is an earlier one, which is nothing new.
    const added = seen === null || turns?.some((turn) => turn.id === seen) === true;
    setArriving(seen !== undefined && added ? (last ?? null) : null);
  }
  const drawn = useCallback(() => {
    setArriving(null);
  }, []);
  return { arriving, drawn };
}
