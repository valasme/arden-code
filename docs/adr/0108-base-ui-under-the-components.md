# 0108. Base UI under the components

- Status: Accepted
- Date: 2026-12-22
- Supersedes the Radix base of [0006](0006-frontend-stack.md), and "overlays keep tw-animate-css" in
  [0054](0054-what-moves-and-how.md), not their other decisions (issues #396 and #401 to #405). Supersedes what
  [0024](0024-areas-context-menus-and-browser-features.md) says a context menu is built on, that it is not modal, and
  that its action waits until it has closed.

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
  are in the app until the last group has moved; then `radix-ui` and `cmdk` go. A test that reads the lockfile
  (`src/tooling/componentLibraries.test.ts`) fails if either comes back, directly or through another package.
- **A part takes the element it is drawn as in `render`,** where Radix had `asChild`. A link that looks like a button
  takes `buttonVariants` as its class: it stays a link, with a link's keys and role.
- **A switch and a radio button stay native buttons** (`nativeButton`). Base UI draws a `<span>` by default, which has
  no disabled state of its own.
- **A tooltip is still read out.** Base UI leaves a tooltip out of the accessibility tree and asks for its text in the
  control's name. Ours says what the name does not, such as the shortcut, so it keeps the `tooltip` role and describes
  its control while it shows.
- **An overlay opens and closes with CSS transitions** from Base UI's `data-starting-style` and to its
  `data-ending-style`, at the pace and curves of ADR 0054, so one that is closed halfway through opening goes back from
  where it is. tw-animate-css has left: nothing uses it.
- **Dialogs and confirmations are one design,** in `components/ui/dialog.tsx`; a confirmation is an alert dialog, which
  a click outside leaves open. A dialog lets go of the page as it starts to close: the focus goes back at once, and
  nothing in it can be pressed again while it fades. One that is drawn only while it is open goes in a
  `DialogPresence`, which keeps it until it has faded out and makes each one a new dialog.
- **A menu does what was chosen as it starts to close,** through an item's `onChoose`: the focus goes back first, so a
  dialog opens over what the menu opened from, and Paste comes before what the person types next. Until now each menu
  kept the choice itself and did it once it had faded out. The menu keeps its words meanwhile (`useWhileOpen`), though
  Pin has made the session pinned.
- **A context menu is Base UI's own.** `ContextMenuHost` still decides what a right click, Shift+F10 or the Menu key is
  about, and hands the point to `components/ui/context-menu.tsx`. Base UI wants the app inside the menu's trigger; ours
  stays an empty, hidden element that is handed the click, because a trigger around the app would take over the presses
  of every menu in it. The menu is modal, which ADR 0024 avoided because it hid the focused field from a screen reader
  while axe counted that as an error. With the focus in the menu, axe finds none.
- **An item that cannot be chosen now can still be reached with the arrow keys,** as in a menu of Windows and in the
  ARIA pattern, and is read as unavailable. One that says why keeps its reason at full contrast.
- **The command palette is an Autocomplete inside a dialog,** in `components/ui/command.tsx`, and `/rewind` uses it too.
  The app's own ranking (`features/commands/ranking.ts`) is the only one: Base UI filters nothing. It ranks by the rules
  `cmdk` had, and gave the same order on 63,686 searches before `cmdk` left. The palette keeps `cmdk`'s keys that Base
  UI has none for: Home, End, and Alt with an arrow to go by group. New is what a screen reader hears: the search
  line's name, how many results there are, and the row Enter would choose.
- **A choice from a list is our `Select`,** not the browser's `<select>`: one component with its label, whose list looks
  like the app's menus. As with the browser's, typing on the control chooses without opening it. The control has the
  width it is given and cuts a longer name off, so choosing moves nothing beside it.
- **A menu is never larger than the room it has** (`--available-width`, `--available-height`): it scrolls instead of
  leaving the window, down to the smallest window at 200% zoom.

## Consequences

- Base UI marks an Esc that closes a tooltip as handled, as Radix did, so `tooltip.tsx` still keeps those presses apart
  for the shortcuts, now from the reason Base UI gives for closing.
- A slider's role and focus are on a hidden range input inside its thumb. The focus outline is drawn round the thumb by
  a rule of its own in `base.css`, and the thumb is placed once it has been measured, before the first paint.
- A hidden input follows each radio button, so a row of joined buttons finds its ends with `first-of-type` and
  `last-of-type`.
- Base UI animates no dialog that is open from the start, so ours is drawn closed once, before the first paint. A test
  that looks at a page after a dialog waits until the dialog has gone.
- Base UI keeps the focus in an open menu or popover with guards: elements hidden from a screen reader that send the
  focus on as soon as they get it. WCAG allows that and axe cannot see it, so `test/axe.ts` leaves the guards out, and
  a test checks that Tab never rests on one.
- A submenu's side is `inline-end`, not `right`, so what slides from a side has a class for each side in both
  directions.
- A submenu follows the pointer across to its items, and closes when a test makes the pointer jump: such a test uses
  the real pointer of `vitest/browser`.
- Base UI keeps a `Select`'s choices on the page, hidden, once its control has had the focus, so what is typed there can
  find them. A test looks for its list by role, which leaves hidden ones out.
- The entry chunk went from 552 kB to 551 kB of minified code, under its budget of 600 kB (ADR 0104). All that the
  first window loads at once went from 1,170 kB to 1,257 kB: Base UI's parts bring more code of their own.
- Each part imported from `@base-ui/react` is listed in `optimizeDeps` in `vite.config.ts`, or a component test on a
  cold cache reloads halfway.
