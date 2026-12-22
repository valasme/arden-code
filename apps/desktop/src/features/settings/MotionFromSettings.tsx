import { domMax, LazyMotion, MotionConfig } from "motion/react";
import type { ReactNode } from "react";

import { useMotionReduced } from "./useMotionReduced";

/**
 * Lets Motion move what is in it, or, `reduced`, puts it in its new place at once, as motion.css does
 * for CSS. It takes both of Motion's switches: `skipAnimations` sets values such as opacity at once,
 * and `reducedMotion` puts a moved element in its new place at once; neither stops both. Motion never
 * follows the system's own setting, which the app's can overrule. `strict` refuses a full `motion`
 * component, which would load all of Motion.
 */
export function MotionFor({
  reduced = false,
  children,
}: {
  reduced?: boolean;
  children: ReactNode;
}) {
  return (
    <LazyMotion features={domMax} strict>
      <MotionConfig skipAnimations={reduced} reducedMotion={reduced ? "always" : "never"}>
        {children}
      </MotionConfig>
    </LazyMotion>
  );
}

/** Lets Motion move what React adds, removes or moves (ADR 0110), as the Reduce motion setting says. */
export function MotionFromSettings({ children }: { children: ReactNode }) {
  return <MotionFor reduced={useMotionReduced()}>{children}</MotionFor>;
}
