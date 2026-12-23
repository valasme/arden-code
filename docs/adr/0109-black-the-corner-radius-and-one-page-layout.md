# 0109. Black, the corner radius, and one page layout

- Status: Accepted; a slider's round thumb superseded by [0114](0114-sliders-follow-the-corner-radius.md)
- Date: 2026-12-22
- Changes the themes and the radii of [0056](0056-the-stock-theme-and-a-lighter-accessibility-bar.md), the width of a
  settings page in [0032](0032-the-redesign.md), and where the inspector shows, with its empty state for no open
  session, in [0070](0070-changes-in-the-inspector.md); changes plan sections 6.1, 6.3, 6.5, 7.1 and 7.2 (issues #396
  and #406 to #409).

## Context

The maintainer asked for a pure black theme for OLED screens, for a say in how round corners are, and for the layout to
be reviewed with the rest of the front end. The review found that Settings and Archived sessions were 40rem wide,
Plugins and the Claude Code page 48rem, so a title jumped sideways from page to page; that the inspector stayed on
pages it had nothing to say about; that Appearance was one long list; and that a reply's headings were larger than the
page's title.

A pure black theme had been agreed before (#384) and closed with the rebrand, not on its merits.

## Decision

- **Black is a theme of its own, after Dark, and a layer over it.** The page has both classes, so what holds for Dark
  holds for Black, and `.black` in `tokens.css` says only what differs. Every surface is `#000000`: what parts one from
  the next is a border, a little stronger than Dark's, and an overlay's edge is drawn in the border color too. Turned
  down: a switch beside the theme ("pure black in Dark"), which is a second setting for one choice.
- **Following the system never gives Black,** and to the system the window is a dark one. Neither Windows nor Linux says
  that a screen is OLED.
- **Corner radius has four choices:** None, Small, Default and Large. A slider was turned down: four can each be looked
  at and tested. Every corner is a part of the one `--radius`, where ADR 0056 took pixels from it or added them, so None
  makes each of them square, and a corner inside another fits it at each choice. At Default the corners are the ones
  ADR 0056 gave. What is round by its meaning (a switch, a radio button, a slider's thumb, a status dot) stays round. No
  component gives a corner in pixels, and a test looks for one on every page.
- **Every page beside the session view shares one centered column,** 48rem with its padding (`components/Page.tsx`), so
  its text is as wide as the reading column. Logs is wider, for its lines. A page keeps room for its scrollbar whether it
  scrolls or not.
- **The inspector shows only with an open session,** since that is what it is about. Elsewhere it is away and its toggle
  says why; back in a session it is as it was left. Changes needs no words for "no session is open" any more.
- **Appearance shows its settings in groups,** each under a heading: Theme, Text, Motion, Window and Sessions. No other
  tab is long enough to need them.
- **Nothing in a reply is larger than the page's title,** and a code block or a table has one frame, not Streamdown's
  box in a box. The rules that take the second one away are in `styles/markdown.css`, over the names Streamdown gives its
  parts.

## Consequences

- A new color token is weighed in three themes: the contrast tests and axe run in Light, Dark and Black, and the design
  system page has screenshots in Black and at None and Large.
- A component copied from shadcn that rounds a corner in pixels fails a test until it uses a radius token.
- An update of Streamdown can rename its parts. The tests of code and tables fail then, not the person's eye.
