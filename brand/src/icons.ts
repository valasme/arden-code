/** App icons: the mark on its tile, and the mark alone, drawn to stay sharp at every size (plan section 8.3). */

import { appIconTile, variants } from "./colors.ts";
import { buildMark, defaultMarkParams } from "./mark.ts";

/** Icons at or below this size get a grid that is snapped to whole pixels. */
const snapLimit = 32;

/** How much of the icon's height a smoothly drawn mark fills, on its own. */
const fill = 0.86;

/** How much of the tile's height the mark fills on the app icon, and how round the tile is. */
const tileFill = 0.64;
const tileRadius = 0.22;

export interface IconOptions {
  /** Snap the grid to whole pixels. On by default for sizes up to 32 px. */
  snap?: boolean;
  color?: string;
}

/**
 * The path of the mark centered in a square of `size` pixels: smoothly, filling `share` of its
 * height, or snapped, with cells `snappedCell` pixels tall.
 *
 * Snapped, the cell height and width are whole numbers of pixels and the mark sits on the pixel
 * grid, so straight edges are crisp instead of blurred across two rows of pixels.
 */
function markPath(size: number, share: number, snappedCell: number | null): string {
  let cellHeight: number;
  let cellRatio = defaultMarkParams.cellRatio;
  let cornerRadius = defaultMarkParams.cornerRadius;
  let joinRadius = defaultMarkParams.joinRadius;
  let origin: { x: number; y: number };

  if (snappedCell !== null) {
    cellHeight = snappedCell;
    const cellWidth = Math.round(defaultMarkParams.cellRatio * cellHeight);
    cellRatio = cellWidth / cellHeight;
    // Radii are whole pixels too, and at least one so the corners are still round.
    cornerRadius =
      Math.max(1, Math.round(defaultMarkParams.cornerRadius * cellHeight)) / cellHeight;
    joinRadius = Math.max(1, Math.round(defaultMarkParams.joinRadius * cellHeight)) / cellHeight;
    origin = {
      x: Math.floor((size - 3 * cellWidth) / 2),
      y: Math.floor((size - 5 * cellHeight) / 2),
    };
  } else {
    cellHeight = (size * share) / 5;
    const markWidth = 3 * cellHeight * cellRatio;
    origin = { x: (size - markWidth) / 2, y: (size - 5 * cellHeight) / 2 };
  }

  return buildMark(
    { ...defaultMarkParams, cellHeight, cellRatio, cornerRadius, joinRadius },
    origin,
  ).path;
}

/** The app icon's snapped cell height: about the smooth one, and never under 2 px, so it still reads. */
const appIconCell = (size: number) => Math.max(2, Math.round((size * tileFill) / 5));

const svgOf = (size: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${body}</svg>`;

/**
 * SVG of the mark alone, centered in a square icon of `size` pixels: the tray icons and the favicon.
 * Snapped, the mark is as large as whole cells allow, as it always was.
 */
export function markIconSvg(size: number, options: IconOptions = {}): string {
  const snap = options.snap ?? size <= snapLimit;
  const color = options.color ?? variants["color-on-light"].mark;
  const path = markPath(size, fill, snap ? Math.floor(size / 5) : null);
  return svgOf(size, `<path fill="${color}" d="${path}"/>`);
}

/**
 * SVG of the app icon: the orange mark on a dark rounded tile, so it stands on any taskbar, light or
 * dark (#213). The tile fills the icon; at small sizes its corners and the mark keep to whole pixels.
 */
export function appIconSvg(size: number, options: IconOptions = {}): string {
  const snap = options.snap ?? size <= snapLimit;
  const color = options.color ?? variants["color-on-light"].mark;
  const radius = snap ? Math.round(size * tileRadius) : size * tileRadius;
  return svgOf(
    size,
    `<rect width="${size}" height="${size}" rx="${radius}" fill="${appIconTile}"/>` +
      `<path fill="${color}" d="${markPath(size, tileFill, snap ? appIconCell(size) : null)}"/>`,
  );
}
