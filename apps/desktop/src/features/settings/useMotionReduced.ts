import { useLayoutEffect, useState, useSyncExternalStore } from "react";

import { motionIsReduced, subscribeToSystemMotion, systemReducesMotion } from "@/lib/appearance";
import { onceItSetsOff } from "@/lib/motion";

import { useSettings } from "./useSettings";

/**
 * Whether motion is reduced: the Reduce motion setting, or the system asking for fewer animations
 * when the setting follows it. CSS reads it from the root (motion.css), Motion from `MotionFromSettings`.
 *
 * The choice that turns it on is the last to move: its own mark sets off for it first, and arrives
 * (ADR 0115). The system asking for less motion moves no mark, so that counts at once.
 */
export function useMotionReduced() {
  const { reduceMotion } = useSettings().appearance;
  const systemReduces = useSyncExternalStore(subscribeToSystemMotion, systemReducesMotion);

  // The choice whose mark has set off, a frame behind the setting.
  const [marked, setMarked] = useState(reduceMotion);
  useLayoutEffect(
    () =>
      onceItSetsOff(() => {
        setMarked(reduceMotion);
      }),
    [reduceMotion],
  );

  return motionIsReduced(reduceMotion, systemReduces) && motionIsReduced(marked, systemReduces);
}
