import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import {
  type GroupImperativeHandle,
  type Layout,
  type LayoutChangedMeta,
  useGroupRef,
} from "react-resizable-panels";

import { focusArea, focusedArea } from "@/features/commands/areas";
import { useRememberedLayout } from "@/features/settings/useRememberedLayout";
import { useSettings } from "@/features/settings/useSettings";
import { narrowest, type SidePanel, useLayoutStore } from "@/state/layout";

import { usePanelSlides, type Widths } from "./usePanelSlides";

/** The panels of the window, by the ids the resizable group knows them by. */
export const panelIds = {
  sidebar: "sidebar",
  session: "session-view",
  inspector: "inspector",
} as const;

const none: Widths = { sidebar: 0, inspector: 0 };
const sidePanels = ["sidebar", "inspector"] as const satisfies readonly SidePanel[];

/** The two handles between the panels, a pixel each. */
const HANDLES = 2;

/**
 * The share of the room each panel gets, in percent. A side panel is as wide as the person left it;
 * where that leaves too little for the session view, the sidebar gives way first.
 */
function sharesOf(room: number, side: Widths): Layout {
  const half = Math.min(side.inspector, room / 2);
  let over = side.sidebar + half + narrowest.session - room;
  const give = (width: number, least: number) => {
    const given = Math.min(Math.max(over, 0), Math.max(width - least, 0));
    over -= given;
    return width - given;
  };
  const sidebar = give(side.sidebar, narrowest.sidebar);
  const inspector = give(half, narrowest.inspector);
  return {
    [panelIds.sidebar]: (sidebar / room) * 100,
    [panelIds.session]: ((room - sidebar - inspector) / room) * 100,
    [panelIds.inspector]: (inspector / room) * 100,
  };
}

/** The widths of the side panels in a layout the group reports. */
const widthsIn = (layout: Layout, room: number): Widths => ({
  sidebar: Math.round(((layout[panelIds.sidebar] ?? 0) / 100) * room),
  inspector: Math.round(((layout[panelIds.inspector] ?? 0) / 100) * room),
});

/** Which side panels stand beside the session view. The inspector can lie over it instead. */
const besideIn = (state: ReturnType<typeof useLayoutStore.getState>) => ({
  sidebar: state.sidebarOpen,
  inspector: state.inspectorOpen && !state.inspectorCovers,
});

/**
 * Gives the side panels that are open the person's own widths, as far as there is room, and returns
 * the widths they got.
 */
function fit(
  group: GroupImperativeHandle,
  room: number,
  open: Readonly<Record<SidePanel, boolean>>,
  own: Widths,
): Widths {
  // Not measured yet.
  if (!Number.isFinite(room)) return none;
  const shares = sharesOf(room, {
    sidebar: open.sidebar ? own.sidebar : 0,
    inspector: open.inspector ? own.inspector : 0,
  });
  return widthsIn(group.setLayout(shares), room);
}

/**
 * Keeps the resizable group and the layout store together (#398): the store says which side panels
 * are open and how much room there is, and the group follows; a handle that opens or shuts one goes
 * the other way. Only what a person does to a handle changes a panel's own width, so a panel that
 * gave way, to the other or to a narrow window, is as wide as before once there is room.
 */
export function useSidePanels() {
  const group = useGroupRef();
  const row = useRef<HTMLDivElement>(null);
  const { startingWidths, remember } = useRememberedLayout();
  const { layout } = useSettings();
  const room = useLayoutStore((state) => state.room);
  const sidebar = useLayoutStore((state) => besideIn(state).sidebar);
  const inspector = useLayoutStore((state) => besideIn(state).inspector);

  // The widths the person gave the panels, those at each step of a change, and those after the last.
  const own = useRef<Widths>(none);
  const live = useRef<Widths>(none);
  const settled = useRef<Widths>(none);
  const byHandle = useRef(false);
  // The room and the page as the panels were last fitted to them.
  const fitted = useRef({ room: Number.NaN, sessionOpen: false });
  const fitting = useRef(false);
  const { slidePanels, stopSlides, ...slides } = usePanelSlides({ sidebar, inspector });

  useLayoutEffect(() => {
    own.current = { sidebar: layout.sidebarWidth, inspector: layout.inspectorWidth };
  }, [layout.sidebarWidth, layout.inspectorWidth]);

  useLayoutEffect(() => {
    const { sessionOpen } = useLayoutStore.getState();
    const open = { sidebar, inspector };
    // What a handle just opened or shut goes on from there; the panels are fitted once it ends.
    if (byHandle.current || !group.current) {
      stopSlides(open);
    } else {
      const before = live.current;
      fitting.current = true;
      settled.current = fit(group.current, room, open, own.current);
      fitting.current = false;
      // Only what the person opened or closed slides. A panel that follows the window's size, or
      // comes and goes with its page, is there at once.
      const last = fitted.current;
      if (last.room === room && last.sessionOpen === sessionOpen) {
        slidePanels(before, settled.current);
      } else {
        stopSlides(open);
      }
      live.current = settled.current;
    }
    fitted.current = { room, sessionOpen };
    byHandle.current = false;
  }, [group, room, sidebar, inspector, slidePanels, stopSlides]);

  /** Tells the store of a window that changed size, which it did when this returns true. */
  const measure = () => {
    if (!row.current) return false;
    const measured = row.current.clientWidth - HANDLES;
    if (measured === useLayoutStore.getState().room) return false;
    useLayoutStore.getState().setRoom(measured);
    return true;
  };

  /** Each step of a change, a drag's too. */
  const onLayoutChange = (changed: Layout) => {
    const resized = measure();
    const before = live.current;
    live.current = widthsIn(changed, useLayoutStore.getState().room);
    // The group moved its panels to fit another window: that opens and shuts nothing.
    if (resized) return;
    if (!fitting.current) stopSlides(besideIn(useLayoutStore.getState()));
    for (const panel of sidePanels) {
      const open = live.current[panel] > 0;
      if (open === before[panel] > 0) continue;
      // Asked again for each panel: opening one can have closed the other.
      const state = useLayoutStore.getState();
      if (open === besideIn(state)[panel]) continue;
      byHandle.current = true;
      state.show(panel, open);
    }
  };

  /** The end of a change: a drag's once the pointer is let go. */
  const onLayoutChanged = (changed: Layout, { isUserInteraction }: LayoutChangedMeta) => {
    byHandle.current = false;
    if (!isUserInteraction) return;
    const state = useLayoutStore.getState();
    const widths = widthsIn(changed, state.room);
    for (const panel of sidePanels) {
      const width = widths[panel];
      // A closed panel has no width of its own: it opens again at its last one.
      if (width === 0 || width === settled.current[panel]) continue;
      own.current = { ...own.current, [panel]: width };
      remember(panel, width);
    }
    if (group.current) {
      settled.current = fit(group.current, state.room, besideIn(state), own.current);
    }
  };

  return {
    group,
    row,
    startingWidths,
    measure,
    onLayoutChange,
    onLayoutChanged,
    ...slides,
  };
}

/** What has the focus in the session view, its message box included, if anything. */
function focusedInSession(): HTMLElement | null {
  const area = focusedArea();
  const inSession = area === "session" || area === "messagebox";
  return inSession && document.activeElement instanceof HTMLElement ? document.activeElement : null;
}

/**
 * When the inspector comes over the session view, the focus that was in it moves to the inspector;
 * when it goes, the focus returns to where it was, or to the session view.
 */
export function useFocusUnderInspector() {
  const covers = useLayoutStore((state) => state.inspectorCovers);
  const covered: RefObject<HTMLElement | null> = useRef(null);
  const leaving = useRef(false);

  // The store tells before the page changes, while the focus is still where the person had it.
  useEffect(
    () =>
      useLayoutStore.subscribe((state, before) => {
        if (state.inspectorCovers === before.inspectorCovers) return;
        if (state.inspectorCovers) covered.current = focusedInSession();
        else leaving.current = focusedArea() === "inspector";
      }),
    [],
  );

  useLayoutEffect(() => {
    if (covers) {
      // A session that opens under it takes the focus only after the store has told (#408).
      covered.current ??= focusedInSession();
      if (covered.current) focusArea("inspector");
      return;
    }
    if (!leaving.current) return;
    leaving.current = false;
    if (covered.current?.isConnected) covered.current.focus();
    else focusArea("session");
    covered.current = null;
  }, [covers]);
}
