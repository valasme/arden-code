import * as m from "motion/react-m";

import { travelling } from "@/lib/motion";
import { cn } from "@/lib/utils";

/**
 * The mark of the one chosen out of a few, such as the fill of a joined button, drawn in it and
 * behind its words. When another is chosen, the mark is drawn in that one and slides there from where
 * it was (ADR 0110). It moves for a new choice only: when the page moves what it is in, it goes along.
 *
 * What it is in is `relative`, its words are `relative z-2`, and the few are in an `isolate`, so that
 * on its way it passes over the others and under their words. A contrast theme draws no fills, and
 * marks the choice its own way.
 */
export function SlidingMark({
  of,
  on,
  className,
}: {
  /** A name for the few, the same in each. */
  of: string;
  /** Which of them it is on. */
  on: string;
  className: string;
}) {
  return (
    <m.span
      aria-hidden
      data-slot="sliding-mark"
      layoutId={of}
      layoutDependency={on}
      transition={travelling}
      className={cn("absolute z-1 rounded-[inherit] forced-colors:hidden", className)}
    />
  );
}
