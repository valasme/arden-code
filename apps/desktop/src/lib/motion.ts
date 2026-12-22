/**
 * The paces of the app (ADR 0110), for what Motion moves: what React adds, removes or moves, such as
 * a sidebar row. The same as tokens.css gives CSS; a test keeps the two the same. Every Motion
 * transition comes from here.
 */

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
