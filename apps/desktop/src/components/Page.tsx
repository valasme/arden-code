import type { ReactNode, Ref } from "react";

import { cn } from "@/lib/utils";

/**
 * A page beside the session view, such as Settings or Plugins: a centered column that scrolls by
 * itself, so the sidebar stays still. The pages share one width (#408), with text as wide as the
 * session view's reading column, and keep the scrollbar's room on a page too short to scroll: a
 * title stays where it is from page to page. `wide` is for a page of long lines, such as Logs. In a
 * narrow session view (ADR 0106) the sides are half as wide, so the rows keep room.
 */
export function Page({
  wide = false,
  ref,
  children,
}: {
  wide?: boolean;
  ref?: Ref<HTMLElement>;
  children: ReactNode;
}) {
  return (
    <main ref={ref} className="h-full overflow-y-auto [scrollbar-gutter:stable]">
      <div
        className={cn(
          "mx-auto px-6 pt-8 pb-12 narrow:px-3",
          wide ? "max-w-[64rem]" : "max-w-[48rem]",
        )}
      >
        {children}
      </div>
    </main>
  );
}
