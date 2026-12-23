# 0110. Motion wherever it says something

- Status: Accepted; the mark of the choice that reduces motion excepted by
  [0115](0115-the-choice-that-reduces-motion-lets-its-own-mark-arrive.md)
- Date: 2026-12-22
- Supersedes [0054](0054-what-moves-and-how.md), and with it "no transitions on controls" in
  [0022](0022-high-contrast-and-component-adjustments.md); changes plan sections 5.3, 7.4 and 10 (issues #396 and #411
  to #414).

## Context

ADR 0054 let overlays, disclosures and the sidebar's rows move, and nothing else. The maintainer asked for "actual
animations on almost everything that needs it". The review found the same from the other side: a panel appeared from
nowhere, a chosen option jumped, a button took a click without a sign, and Copy said so only in a notice at the other
end of the window.

ADR 0054 kept the panels still for a reason that stands: their width is the transcript's width, and animating a width
lays out a session of 10,000 messages on every frame. Its other reason, that motion on a control is decoration, is the
one this record changes.

## Decision

- **The rule.** Something moves when that shows where a thing came from or went, that a control heard the person, or
  that a state changed. What says none of these stays still.
- **Three paces,** as tokens in `tokens.css` with Fluent 2's curves:

  | Pace           | For                                              | Duration          | Curve                             |
  | -------------- | ------------------------------------------------ | ----------------- | --------------------------------- |
  | Answer         | hover, press, a color that changes               | 100 ms            | easy ease                         |
  | Open and close | overlays, disclosures, items, pages, small marks | 160 ms and 120 ms | decelerate-mid and accelerate-min |
  | Travel         | a panel, the message box, the mark of a choice   | 240 ms            | decelerate-mid                    |

- **Controls answer.** Buttons, links and rows change color and go down 1px when pressed. A switch's thumb, the mark of
  the chosen one of a few, and the mark of a page's open tab slide to their new place. A chevron turns with what it
  opens. Copy becomes a check for two seconds, and Send becomes Stop where it was.
- **Panels travel by transform.** A panel's width changes once, in one step; then the panel and the session view slide
  from where they were. Nothing is laid out on the way, which answers ADR 0054's objection. Toggled again halfway, it
  turns around. A drag of a panel's edge follows the pointer and is never animated. Only what the person opened or closed
  slides: a panel that comes or goes with the window's size, or with its session, does so at once. In a small window the
  inspector slides over the session view, which stays drawn until it is covered. A panel on its way out is `inert` at
  once, and F6 passes it over.
- **A page fades in and rises 4px,** and so does what another tab of it shows, under a title that stays. The old one is
  gone at once, and the new one takes clicks and keys from its first frame. It starts at a fifth of its opacity, as the
  window would blink if it started clear. The sidebar's content slides in beside it the same way: from the right going
  into a page, from the left coming back to the sessions. A session, and the welcome state, show at once.
- **In a session, what arrives while it is open comes in:** a turn, an item, a question, an approval, a plan. What was
  there when it opened does not, nor do earlier turns read at the top. A card that was answered folds into its line.
  Text never comes in this way: it streams.
- **The message box travels** from the welcome state to its place in the session started there. They are two boxes, so
  the second starts where the first one was, with its focus, its cursor and its words. For that the session must open
  whole in one step: `create_session` answers all of the session rather than its row in the list, and what was written
  on the welcome state goes along with the session, which narrows
  [0046](0046-the-message-box-keeps-its-draft.md): it stays there when the person opens anything else.
- **A list shows what changed in it:** a row that comes, moves or leaves. In the lists of the pages and of the Changes
  pane a row opens to its height and closes again, so what is under it does not jump. One that leaves is `inert` at once,
  and gives the focus to the row that takes its place. Searching, filtering, sorting and a refresh that changes nothing
  move no row. A list that is shown with more than 200 rows moves none: Motion would measure each of them whenever the
  list is read again.
- **An error note opens in place** and pushes what is under it down as it does. It is an alert with all its words from
  its first frame, so it is announced at once. One that comes with its page is there with it.
- **A percentage that changes counts to its new value:** how full the context window is, and the usage limits.
- **What never moves:** the focus outline; the highlight the arrow keys move in a menu, a list of choices or the
  palette; text as it is typed or streamed
  ([0049](0049-a-reply-streams-at-a-steady-pace.md)); the window buttons, which are the system's by habit; a drag; the first paint
  of the app or of a session; and a change of theme, zoom or corners, which `lib/atOnce.ts` holds still.
- **Two tools, as before.** CSS moves what has its states in the page; Motion moves what React adds, removes or
  rearranges. The rules are in one place each, `styles/motion.css` and `lib/motion.ts`, with the same values, which a
  test compares. What must be measured first is started from code at those same paces: `lib/slide.ts` slides a panel
  and the message box from where they were, and `lib/settle.ts` opens a note and folds an answered card.
- **Reduced motion ends all of it at once but a spinner,** as in ADR 0054: in CSS through `data-motion="reduce"`. In
  Motion it is now the switch for the whole page, `MotionGlobalConfig.skipAnimations`, and no longer `MotionConfig`: an
  element keeps what that said when it was first drawn, so a row drawn before the setting changed went on moving.
- **The checks change sides.** They no longer ask where a transition is but what it is made of: a source check fails on
  a duration or a curve that is not a token, on `transition-all` and its like, which would move the focus outline, and
  on a Motion transition outside `lib/motion.ts`. Browser tests open every page and check that its first paint is still,
  and press the controls with reduced motion on.

Turned down: springs, whose length depends on the distance, so no token could say it; the View Transitions API, which
draws a picture over the page that takes its clicks while it runs; and a setting for the speed, since Reduce motion is the choice that matters.

## Consequences

- A test that measures or reads a color right after a change can catch it halfway: it waits with `animationsDone`, and
  the accessibility check does so itself.
- A component copied from shadcn that brings `transition-all` or a duration of its own fails the source check.
- A mark that slides needs the few it slides between to share a name and to be drawn in one part of the page.
- The maintainer, who uses reduced motion, reviews this work with Reduce motion set to "Do not reduce".
