# 0114. Sliders follow the corner radius

- Status: Accepted
- Date: 2026-12-23
- Supersedes the part of [0109](0109-black-the-corner-radius-and-one-page-layout.md) that keeps a slider's thumb round;
  changes plan section 7.1 (issue #432).

## Context

ADR 0109 kept four shapes round at every corner radius, by their meaning: a switch, a radio button, a slider's thumb and
a status dot. With a corner radius of None, the two sliders in Appearance then had a circle on a track with round ends
beside square buttons, and it looked like a mistake. A circle says what a radio button and a status dot are, and a pill
says what a switch is. Nothing about a slider is said by its thumb being round.

## Decision

- **A slider follows the setting:** its thumb and its track have the whole radius, `--radius`, as `rounded-lg`.
- **Its size does the rest.** The thumb is 16 px at 100% zoom, so it is square at None, a rounded square at Small (4 px),
  all but a circle at Default (7.2 px) and a circle at Large, where 12 px is more than half of it. The track is 4 px
  high, so its ends are square at None and round at every other choice. The track cuts the filled part to its shape.
- **Turned down:** square at None and a circle at the rest, which needs a rule for sliders alone.
- **Switches, radio buttons and status dots stay round,** as ADR 0109 says.

## Consequences

- At Default the thumb is a hair short of a circle: 7.2 px where 8 px is one.
- The corner tests count a slider among what follows the setting, not among what is round by its meaning.
- A larger slider would look less round at the same choice, as a larger button does.
