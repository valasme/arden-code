# 0068. The app icon on a dark tile

- Status: Accepted
- Date: 2026-11-28
- Changes the app icon of [0011](0011-brand-assets-from-code.md) and plan sections 8.1, 8.3 and 8.4.

## Context

The app icon was the mark alone on a transparent ground. Beside other apps on the taskbar, which sit on tiles
of their own, it looked unfinished, and on a light taskbar the orange cells lost their edges. The maintainer
asked for a background (#213), compared four (dark, warm light, orange with a light mark, and brown), and chose
between the dark and the orange one.

## Decision

- **The app icon is the orange mark on a dark rounded tile,** `#1C1C1C`, near the dark theme's background. The
  tile fills the icon with corners of 22% of its size; the mark fills 64% of its height.
- **Not the orange tile:** it would turn the mark off-white, against plan section 8.2's one mark color, and a
  light mark on orange is about 2.4:1, which blurs at 16 px; orange on the dark tile is about 7:1.
- **At 32 px and below** the tile's corners and the mark keep to whole pixels; a cell is at least 2 px tall, so
  only the cells' rounded corners blend.
- **It is the Windows `.ico` and the 1024 px master,** from which Tauri's icon set, Linux's included, is built.
  The tray icons and the favicon stay the mark alone: a tray icon is a glyph, and a browser tab is small.
- `brand/src/icons.ts` draws it (`appIconSvg`), so the code stays the source of truth (plan section 8.5).

## Consequences

- The installer's header and sidebar images, which show the logo on white, do not change.
- A new icon size takes its tile and snapping from the same function, and the brand tests check both.
