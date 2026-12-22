import { ChevronRightIcon } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * The mark that says a line opens (F-310): it points to the line's text while folded, and turns to
 * point down as it opens (motion.css). It is in the `summary` of a disclosure, or in a button that
 * says with `aria-expanded` whether what it opens is there.
 */
export function Chevron({ className }: { className?: string }) {
  return (
    <ChevronRightIcon
      aria-hidden
      data-chevron
      className={cn("size-3.5 shrink-0 text-muted-foreground", className)}
      strokeWidth={1.5}
    />
  );
}
