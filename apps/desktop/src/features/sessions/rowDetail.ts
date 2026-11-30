import type { RowDetail } from "@/ipc/bindings";

/** How much a session's row in the sidebar can show, from least to most (#239). */
export const rowDetails = ["title", "status", "details"] as const satisfies readonly RowDetail[];

/** The level after this one, back to Title only after Details. */
export function nextRowDetail(detail: RowDetail): RowDetail {
  return rowDetails[(rowDetails.indexOf(detail) + 1) % rowDetails.length] ?? "title";
}
