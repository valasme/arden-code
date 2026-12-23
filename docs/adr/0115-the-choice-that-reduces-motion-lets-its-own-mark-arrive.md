# 0115. The choice that reduces motion lets its own mark arrive

- Status: Accepted
- Date: 2026-12-23
- Makes one exception to "reduced motion ends all of it at once" in [0110](0110-motion-where-it-says-something.md);
  changes plan section 7.4 (issue #433).

## Context

In Settings → Appearance → Reduce motion, the click that chooses "Reduce" also ended the slide it started: the mark was on
"Do not reduce" in one frame and on "Reduce" in the next. It is the one control whose answer turns off answers, and it
looked broken. Choosing "Do not reduce" jumped too, as the mark was drawn in its new place just before motion was on.

Measured by the frame in the Linux app: the setting's row drew its new choice about 10 ms before the rest of the page
heard of the setting, and WebKitGTK can draw a frame in between. So whether the mark slid was up to chance.

## Decision

- **This one slide finishes.** The choice that turns reduced motion on, "Reduce" or "Same as the system" while the system
  asks for less, takes effect one frame after it is drawn. By then its mark has set off, and it arrives in 240 ms at the
  pace of any other mark. What sets off after that frame is still. The same goes for this change made by the
  setting's reset or in the settings file.
- **Turning it off counts at once,** in the same step as the choice is drawn, so that mark slides as well.
- **Nothing else waits.** The system asking for less motion moves no mark, so it counts at once, as before. A choice made
  while motion is reduced already, such as from "Reduce" to "Same as the system", does not slide.
- **A chosen setting reaches the whole page in one step.** `useChangeSetting` is no `useMutation` any more, which draws
  its own row once before the setting is shown.
- **Turned down:** a timer of 240 ms before reduced motion counts, as anything else the person does meanwhile would move
  too; and an animation of its own for this mark, which would be a second way to slide.

## Consequences

- For one frame after the choice the page still says `data-motion="full"`. A test that chooses it waits for the
  attribute, as it does for any setting.
- Reduced motion never cut short a move that was under way, and still does not: Motion and CSS both read it as a move
  starts. The exception is in when it counts, not in what it does.
