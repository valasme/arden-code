import { domMax, LazyMotion, MotionGlobalConfig } from "motion/react";
import { type ReactNode, useLayoutEffect } from "react";

import { useMotionReduced } from "./useMotionReduced";

/**
 * Lets Motion move what is in it, or, `reduced`, puts everything in its new place at once, as
 * motion.css does for CSS. Motion's switch for the whole page does it, not `MotionConfig`: an
 * element keeps what that said when it was first drawn, so what is on the page when the setting
 * changes would go on as before. Motion never follows the system's own setting, which the app's can
 * overrule. `strict` refuses a full `motion` component, which would load all of Motion.
 */
export function MotionFor({
  reduced = false,
  children,
}: {
  reduced?: boolean;
  children: ReactNode;
}) {
  useLayoutEffect(() => {
    MotionGlobalConfig.skipAnimations = reduced;
  }, [reduced]);

  return (
    <LazyMotion features={domMax} strict>
      {children}
    </LazyMotion>
  );
}

/** Lets Motion move what React adds, removes or moves (ADR 0110), as the Reduce motion setting says. */
export function MotionFromSettings({ children }: { children: ReactNode }) {
  return <MotionFor reduced={useMotionReduced()}>{children}</MotionFor>;
}
