import type { LucideIcon, LucideProps } from "lucide-react";
import { forwardRef } from "react";

import claudeSymbol from "../../../../../brand/reference/agents/claude-symbol.svg";

/**
 * Claude's symbol, as supplied (ADR 0064): drawn as an image inside an icon-sized SVG, so it takes
 * an icon's place and size, and the UI's stroke and color never change the artwork.
 */
export const ClaudeLogo: LucideIcon = forwardRef<SVGSVGElement, LucideProps>(function ClaudeLogo(
  { size = 24, strokeWidth: _strokeWidth, absoluteStrokeWidth: _absolute, ...props },
  ref,
) {
  return (
    <svg
      {...props}
      ref={ref}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      xmlns="http://www.w3.org/2000/svg"
    >
      <image href={claudeSymbol} width="100" height="100" />
    </svg>
  );
});
