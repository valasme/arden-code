import { useState } from "react";

/**
 * Whether a value has changed since the component was first drawn. What a change brings may move as
 * it comes in; what was there at first may not (ADR 0110).
 */
export function useHasChanged(value: unknown): boolean {
  const [first] = useState(value);
  const [changed, setChanged] = useState(false);
  if (!changed && value !== first) setChanged(true);
  return changed;
}
