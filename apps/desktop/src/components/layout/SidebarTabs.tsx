import { createContext, type ReactNode, use, useId } from "react";

import { SlidingMark } from "@/components/ui/sliding-mark";

/** The name the tabs of a page share, for the mark that slides from one to the next. */
const TabsId = createContext("");

/** The tabs of a page, in the sidebar: a list of links, each with the look `sidebarTab`. */
export function SidebarTabs<Tab extends string>({
  label,
  tabs,
  children,
}: {
  label: string;
  tabs: readonly Tab[];
  /** The link to a tab. */
  children: (tab: Tab) => ReactNode;
}) {
  const id = useId();
  return (
    <TabsId value={id}>
      <nav aria-label={label}>
        <ul className="isolate flex flex-col gap-px">
          {tabs.map((tab) => (
            <li key={tab}>{children(tab)}</li>
          ))}
        </ul>
      </nav>
    </TabsId>
  );
}

/** What is in a tab's link: its name, over the mark of the open tab. */
export function SidebarTabName({
  tab,
  open,
  children,
}: {
  tab: string;
  open: boolean;
  children: ReactNode;
}) {
  const tabs = use(TabsId);
  return (
    <>
      {open ? <SlidingMark of={tabs} on={tab} className="inset-0 bg-sidebar-selected" /> : null}
      <span className="relative z-2 truncate">{children}</span>
    </>
  );
}
