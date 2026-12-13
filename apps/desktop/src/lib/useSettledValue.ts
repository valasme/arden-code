import { useEffect, useState } from "react";

/**
 * `value` once it has stayed the same for `delay` milliseconds: what a status line announces, so a
 * screen reader hears where typing ended, not each step on the way.
 */
export function useSettledValue<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => {
      setSettled(value);
    }, delay);
    return () => {
      clearTimeout(timer);
    };
  }, [value, delay]);
  return settled;
}
