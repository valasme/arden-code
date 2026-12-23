/**
 * The paces of the app (ADR 0110), for what Motion moves: what React adds, removes or moves, such as
 * a sidebar row. The same as tokens.css gives CSS; a test keeps the two the same. Every Motion
 * transition comes from here.
 */

import { animate, cancelFrame, frame } from "motion/react";

/** A control's answer to the person: Fluent 2's easy ease curve. */
export const answering = { duration: 0.1, ease: [0.33, 0, 0.67, 1] } as const;

/** Coming in, or moving to a new place: Fluent 2's decelerate-mid curve. */
export const opening = { duration: 0.16, ease: [0, 0, 0, 1] } as const;

/** Leaving: Fluent 2's accelerate-min curve. */
export const closing = { duration: 0.12, ease: [0.8, 0, 0.78, 1] } as const;

/** Going across the window, or from one choice to the next: decelerate-mid again. */
export const travelling = { duration: 0.24, ease: [0, 0, 0, 1] } as const;

/**
 * A section of rows under its label, which slides to its new place as its rows do and fades out
 * whole, its last rows with it, when it leaves. It comes at once, so a row moving into it, as into
 * Pinned, shows its own move. Spread on an `m.section` inside `AnimatePresence`.
 */
export const listSection = {
  layout: "position",
  exit: { opacity: 0, transition: closing },
  transition: opening,
} as const;

/**
 * A row of a list, which moves and leaves as its section does and also fades in when it comes. It
 * slides to its new place even into another list with the same `layoutId`. Spread on an `m.li`
 * inside `AnimatePresence`.
 */
export const listRow = {
  ...listSection,
  initial: { opacity: 0 },
  animate: { opacity: 1 },
} as const;

/**
 * A row of a list on a page, such as an installed plugin. It opens in place as it comes and closes
 * as it leaves, so what is under it follows, and slides when it changes places. It is cut off at its
 * edge only on the way, or it would cut the focus outline too. Spread on an `m.li` inside
 * `AnimatePresence`.
 */
export const pageRow = {
  layout: "position",
  initial: { opacity: 0, height: 0, overflow: "clip" },
  animate: { opacity: 1, height: "auto", transitionEnd: { overflow: "visible" } },
  exit: { opacity: 0, height: 0, overflow: "clip", transition: closing },
  transition: opening,
} as const;

/**
 * Words that come and go where they are, such as what the status bar says of a reply. They start a
 * little drawn, so they can be read from their first frame. Spread on an `m.span` inside
 * `AnimatePresence`.
 */
export const passingWords = {
  initial: { opacity: 0.2 },
  animate: { opacity: 1, transition: opening },
  exit: { opacity: 0, transition: closing },
} as const;

/**
 * What takes the place of the sidebar's content: it slides in from its side, `from` away, and is
 * there to read before it stops. The old content is gone at once, so the new is never quite clear.
 * Spread on an `m.div` or `m.nav`, with `false` for what is there at first.
 */
export const intoTheSidebar = (from: string | false) =>
  ({
    initial: from !== false && { opacity: 0.2, transform: `translateX(${from})` },
    animate: { opacity: 1, transform: "none" },
    transition: { ...travelling, opacity: opening },
  }) as const;

/**
 * The inspector where it lies over the session view: it slides in from the right of the window, and
 * back out. Spread on an `m.div` as wide as the session view, inside `AnimatePresence`.
 */
export const overFromTheRight = {
  initial: { transform: "translateX(100%)" },
  animate: { transform: "translateX(0%)" },
  exit: { transform: "translateX(100%)" },
  transition: travelling,
} as const;

/** Counts from one number to another, saying each on its way to `show`. Call what it answers to stop. */
export function count(from: number, to: number, show: (now: number) => void): () => void {
  const move = animate(from, to, { ...travelling, onUpdate: show });
  return () => {
    move.stop();
  };
}

/**
 * Calls `then` in the next frame, once what was just drawn in a new place has set off from the old
 * one. Call what it answers to call it off.
 */
export function onceItSetsOff(then: () => void): () => void {
  // Motion starts its moves in a frame's update, which comes before this step of it.
  const step = frame.postRender(then);
  return () => {
    cancelFrame(step);
  };
}
