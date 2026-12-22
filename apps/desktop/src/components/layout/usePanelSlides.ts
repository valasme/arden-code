import { useCallback, useRef, useState } from "react";

import { slide, stopSliding } from "@/lib/slide";
import type { SidePanel } from "@/state/layout";

/** How wide each side panel is, 0 when it is closed, in pixels. */
export type Widths = Readonly<Record<SidePanel, number>>;

type Open = Readonly<Record<SidePanel, boolean>>;

const sidePanels = ["sidebar", "inspector"] as const satisfies readonly SidePanel[];

/** Which way is into the window from a panel's side. */
const inward = { sidebar: 1, inspector: -1 } as const satisfies Record<SidePanel, 1 | -1>;

/**
 * What is left of a panel: all of it while it is open, and until its closing has begun; then its
 * last width, which it keeps on its way out; and nothing when it is gone.
 */
type Left = "all" | number;

/**
 * Slides the side panels in and out, and the session view to its new place between them (#412). The
 * widths have changed by then, once and in one step: a session of thousands of messages is laid out
 * once, not on every frame. A panel on its way out is `leaving`, as wide as it was, and `hidden`
 * only once it is out of the window.
 */
export function usePanelSlides(open: Open) {
  const sessionSlide = useRef<HTMLDivElement>(null);
  const sidebarSlide = useRef<HTMLDivElement>(null);
  const inspectorSlide = useRef<HTMLDivElement>(null);
  const sidebarHandle = useRef<HTMLDivElement>(null);
  const inspectorHandle = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState<Readonly<Record<SidePanel, Left>>>({
    sidebar: open.sidebar ? "all" : 0,
    inspector: open.inspector ? "all" : 0,
  });

  /** From the widths the panels had to the ones they have now. */
  const slidePanels = useCallback((before: Widths, after: Widths) => {
    const parts = {
      sidebar: [sidebarSlide, sidebarHandle],
      inspector: [inspectorSlide, inspectorHandle],
    } as const;
    let middle = 0;
    for (const panel of sidePanels) {
      const [{ current: content }, { current: handle }] = parts[panel];
      const closing = after[panel] === 0;
      const x = inward[panel] * (after[panel] - before[panel]);
      middle += x / 2;
      if (!content || (before[panel] === 0) === closing) {
        // A handle has shut it already, or it was on its way out when the other one was toggled.
        if (closing) setLeft((now) => (now[panel] === "all" ? { ...now, [panel]: 0 } : now));
        continue;
      }
      setLeft((now) => ({ ...now, [panel]: closing ? before[panel] : "all" }));
      if (handle) void slide(handle, { x });
      void slide(content, { x }).then((arrived) => {
        if (arrived && closing) setLeft((now) => ({ ...now, [panel]: 0 }));
      });
    }
    // The session view's words are in its middle: they go along with it, and do not jump first.
    if (sessionSlide.current && middle !== 0) void slide(sessionSlide.current, { x: middle });
  }, []);

  /** Puts everything in its place at once, as when a handle that is dragged takes over. */
  const stopSlides = useCallback((now: Open) => {
    for (const { current } of [
      sessionSlide,
      sidebarSlide,
      inspectorSlide,
      sidebarHandle,
      inspectorHandle,
    ]) {
      if (current) stopSliding(current);
    }
    const sidebar = now.sidebar ? "all" : 0;
    const inspector = now.inspector ? "all" : 0;
    setLeft((was) =>
      was.sidebar === sidebar && was.inspector === inspector ? was : { sidebar, inspector },
    );
  }, []);

  const drawn = (panel: SidePanel) => {
    const width = left[panel];
    return {
      hidden: !open[panel] && width === 0,
      leaving: open[panel] || width === "all" ? 0 : width,
    };
  };

  return {
    sessionSlide,
    sidebarSlide,
    inspectorSlide,
    sidebarHandle,
    inspectorHandle,
    drawn: { sidebar: drawn("sidebar"), inspector: drawn("inspector") },
    slidePanels,
    stopSlides,
  };
}
