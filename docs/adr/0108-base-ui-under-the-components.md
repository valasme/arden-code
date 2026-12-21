# 0108. Base UI under the components

- Status: Accepted
- Date: 2026-12-22
- Supersedes the Radix base of [0006](0006-frontend-stack.md), and "overlays keep tw-animate-css" in
  [0054](0054-what-moves-and-how.md), not their other decisions (issues #396 and #401 to #405).

## Context

The maintainer required Radix when the stack was chosen (ADR 0006), and in December 2026 asked to leave it for Base
UI, which shadcn/ui has made its default since. Three things in the app work around Radix or cannot be had from it: a
right click opens a dropdown menu placed by hand, because the app has no context menu of its own; an overlay that is
closed while it still opens jumps, because a CSS animation cannot turn round; and `cmdk`, which draws the command
palette, brings Radix's dialog along with it.

## Decision

- **Every component in `components/ui` that needs behavior gets it from `@base-ui/react`.** shadcn's CLI adds the
  Base UI version of a component from now on (`base-lyra` in `components.json`). What the browser already does needs no
  library: a button is a `<button>` and a label is a `<label>`.
- **Radix leaves by groups of components, and the app works after each one.** Tests of what a group does (names, roles,
  keys, right to left, disabled, focus) are written and passed on Radix first, and pass unchanged after. Both libraries
  are in the app until the last group has moved; then `radix-ui` and `cmdk` go, and CI fails if either comes back,
  directly or through another package.
- **A part takes the element it is drawn as in `render`,** where Radix had `asChild`. A link that looks like a button
  takes `buttonVariants` as its class: it stays a link, with a link's keys and role.
- **A switch and a radio button stay native buttons** (`nativeButton`). Base UI draws a `<span>` by default, which has
  no disabled state of its own.
- **A tooltip is still read out.** Base UI leaves a tooltip out of the accessibility tree and asks for its text in the
  control's name. Ours says what the name does not, such as the shortcut, so it keeps the `tooltip` role and describes
  its control while it shows.
- **An overlay opens and closes with CSS transitions** from Base UI's `data-starting-style` and to its
  `data-ending-style`, at the pace and curves of ADR 0054, so one that is closed halfway through opening goes back from
  where it is. tw-animate-css leaves with the last overlay that uses it.
- **Dialogs and confirmations are one design,** in `components/ui/dialog.tsx`; a confirmation is an alert dialog, which
  a click outside leaves open. A dialog lets go of the page as it starts to close: the focus goes back at once, and
  nothing in it can be pressed again while it fades. One that is drawn only while it is open goes in a
  `DialogPresence`, which keeps it until it has faded out and makes each one a new dialog.

## Consequences

- Base UI marks an Esc that closes a tooltip as handled, as Radix did, so `tooltip.tsx` still keeps those presses apart
  for the shortcuts, now from the reason Base UI gives for closing.
- A slider's role and focus are on a hidden range input inside its thumb. The focus outline is drawn round the thumb by
  a rule of its own in `base.css`, and the thumb is placed once it has been measured, before the first paint.
- A hidden input follows each radio button, so a row of joined buttons finds its ends with `first-of-type` and
  `last-of-type`.
- Base UI animates no dialog that is open from the start, so ours is drawn closed once, before the first paint. A test
  that looks at a page after a dialog waits until the dialog has gone.
- Each part imported from `@base-ui/react` is listed in `optimizeDeps` in `vite.config.ts`, or a component test on a
  cold cache reloads halfway.
