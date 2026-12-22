import type { ReactNode } from "react";

/** The heading over a group of rows on a settings tab, which names their list with its `id`. */
export function GroupHeading({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <h2 id={id} className="mt-8 mb-2 text-xs font-medium text-muted-foreground first:mt-0">
      {children}
    </h2>
  );
}
