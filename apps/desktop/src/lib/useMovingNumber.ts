import { useLayoutEffect, useRef, useState } from "react";

import { count } from "./motion";

/**
 * A whole number on its way to a new `value` (ADR 0110): it counts there from what is shown, so the
 * change is seen, also when `value` changes again on the way. Its first value is there at once.
 */
export function useMovingNumber(value: number): number {
  const [shown, setShown] = useState(value);
  const from = useRef(value);

  useLayoutEffect(() => {
    if (from.current === value) return undefined;
    const show = (now: number) => {
      from.current = now;
      setShown(now === value ? value : Math.round(now));
    };
    // Before the browser draws, so with reduced motion not even a frame has the old value.
    if (document.documentElement.dataset["motion"] === "reduce") {
      show(value);
      return undefined;
    }
    return count(from.current, value, show);
  }, [value]);

  return shown;
}
