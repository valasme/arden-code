/**
 * The look of a row in the sidebar (ADR 0032): 28px tall, rounded, no border, filled on hover and
 * when it is the open page. Its text stays on one line, however narrow the sidebar (#128): a name in
 * a `truncate` ends in an ellipsis where it does not fit. The open page's row has a fill of its own,
 * which stands out from the sidebar (#409), and quiet text dark enough to read on it.
 */
const row =
  "flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-start text-sm whitespace-nowrap text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground [&.active]:font-medium [&.active]:[--muted-foreground:var(--sidebar-selected-muted)] forced-colors:hover:outline forced-colors:hover:outline-1 forced-colors:[&.active]:underline";

export const sidebarRow = `${row} [&.active]:bg-sidebar-selected`;

/** A row that is one of a page's tabs: the fill of the open one is a mark that slides (SidebarTabs). */
export const sidebarTab = `${row} relative`;
