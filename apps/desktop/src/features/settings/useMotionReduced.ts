import { useSyncExternalStore } from "react";

import { motionIsReduced, subscribeToSystemMotion, systemReducesMotion } from "@/lib/appearance";

import { useSettings } from "./useSettings";

/**
 * Whether motion is reduced: the Reduce motion setting, or the system asking for fewer animations
 * when the setting follows it. CSS reads it from the root (motion.css), Motion from `MotionFromSettings`.
 */
export function useMotionReduced() {
  const { reduceMotion } = useSettings().appearance;
  const systemReduces = useSyncExternalStore(subscribeToSystemMotion, systemReducesMotion);
  return motionIsReduced(reduceMotion, systemReduces);
}
