import { create } from "zustand";

/** A panel at a side of the session view, which the person opens and closes. */
export type SidePanel = "sidebar" | "inspector";

/** The narrowest each part of the window can be, in pixels. */
export const narrowest = { sidebar: 180, session: 320, inspector: 240 } as const;

/** What the person asked for, and the room there is for it. */
interface Asked {
  /** The side panels the person wants open, whether or not there is room for them. */
  wanted: Readonly<Record<SidePanel, boolean>>;
  /** The side panel opened last, which stays when there is no room for both. */
  newest: SidePanel;
  /** The width the sidebar, the session view and the inspector share, in pixels. */
  room: number;
  /** Whether the inspector was opened where it does not fit beside the session view. */
  openedOver: boolean;
  /** Whether a session is open: the inspector shows only with one (#408). */
  sessionOpen: boolean;
}

/** What is on screen. */
interface Shown {
  /** The sidebar with projects and sessions. Open by default. */
  sidebarOpen: boolean;
  /** The inspector on the right. Hidden by default. */
  inspectorOpen: boolean;
  /** Whether the inspector lies over the session view, for want of room beside it. */
  inspectorCovers: boolean;
}

interface LayoutState extends Asked, Shown {
  toggleSidebar: () => void;
  toggleInspector: () => void;
  /** Opens a side panel, or closes it. */
  show: (panel: SidePanel, open: boolean) => void;
  /** The window, and so the room, became wider or narrower. */
  setRoom: (room: number) => void;
  /** A session opened, or the page became one without a session. */
  setSessionOpen: (open: boolean) => void;
}

/**
 * Which side panels there is room for (#398). With room for only one, the one opened last stays and
 * the other comes back once it can. Where the inspector does not fit beside the session view at all,
 * it lies over it, but only when it was opened there: a window made smaller keeps its session view.
 * On a page without a session the inspector is away and takes no room, and what was asked for it is
 * kept for the next session (#408).
 */
function arrange(asked: Asked): Asked & Shown {
  const { wanted, newest, room, sessionOpen } = asked;
  const besideSession = room >= narrowest.session + narrowest.inspector;
  const allFit = room >= narrowest.sidebar + narrowest.session + narrowest.inspector;
  const openedOver = asked.openedOver && wanted.inspector && !besideSession;
  const inspector = sessionOpen && wanted.inspector;
  const mustChoose = besideSession && !allFit && wanted.sidebar && inspector;
  return {
    ...asked,
    openedOver,
    sidebarOpen: wanted.sidebar && !(mustChoose && newest === "inspector"),
    inspectorOpen:
      inspector && (besideSession ? !(mustChoose && newest === "sidebar") : openedOver),
    inspectorCovers: inspector && openedOver,
  };
}

function ask(asked: Asked, panel: SidePanel, open: boolean): Asked {
  const wanted = { ...asked.wanted, [panel]: open };
  if (!open) return { ...asked, wanted };
  return {
    ...asked,
    wanted,
    newest: panel,
    openedOver: asked.openedOver || panel === "inspector",
  };
}

/** Which regions of the window are shown. Their sizes belong to the resizable panels. */
export const useLayoutStore = create<LayoutState>()((set) => ({
  ...arrange({
    wanted: { sidebar: true, inspector: false },
    newest: "sidebar",
    room: Number.POSITIVE_INFINITY,
    openedOver: false,
    sessionOpen: false,
  }),
  toggleSidebar: () => {
    set((state) => arrange(ask(state, "sidebar", !state.sidebarOpen)));
  },
  toggleInspector: () => {
    set((state) => arrange(ask(state, "inspector", !state.inspectorOpen)));
  },
  show: (panel, open) => {
    set((state) => arrange(ask(state, panel, open)));
  },
  setRoom: (room) => {
    set((state) => (state.room === room ? state : arrange({ ...state, room })));
  },
  setSessionOpen: (sessionOpen) => {
    set((state) => arrange({ ...state, sessionOpen }));
  },
}));
