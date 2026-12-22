import { useParams } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { useHasChanged } from "@/lib/useHasChanged";
import { cn } from "@/lib/utils";

import { ArrivesWhole } from "./OpensInPlace";

/**
 * A page beside the session view, such as Settings or Plugins: a centered column that scrolls by
 * itself, so the sidebar stays still. The pages share one width (#408), with text as wide as the
 * session view's reading column, and keep the scrollbar's room on a page too short to scroll: a
 * title stays where it is from page to page. `wide` is for a page of long lines, such as Logs. In a
 * narrow session view (ADR 0106) the sides are half as wide, so the rows keep room.
 *
 * It fades in and rises to its place (ADR 0110), but for the app's first page (AppShell).
 */
export function Page({ wide = false, children }: { wide?: boolean; children: ReactNode }) {
  return (
    <main className="h-full overflow-y-auto [scrollbar-gutter:stable]">
      <div
        className={cn(
          "in-data-navigated:comes-in",
          "mx-auto px-6 pt-8 pb-12 narrow:px-3",
          wide ? "max-w-[64rem]" : "max-w-[48rem]",
        )}
      >
        <ArrivesWhole>{children}</ArrivesWhole>
      </div>
    </main>
  );
}

/** What the open tab of a page decides. Another tab's comes in as a page does; what is around stays. */
export function PageTab({ children }: { children: ReactNode }) {
  const { tab } = useParams({ strict: false });
  const changed = useHasChanged(tab);
  return (
    <div key={tab} className={cn(changed && "comes-in")}>
      <ArrivesWhole>{children}</ArrivesWhole>
    </div>
  );
}
