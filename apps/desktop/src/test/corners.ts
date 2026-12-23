import { onTestFinished } from "vitest";

import type { CornerRadius } from "@/ipc/bindings";
import { paintCornerRadius } from "@/lib/appearance";

/** Paints the page with a corner radius, as the app does, until the test ends. */
export function withCornerRadius(cornerRadius: CornerRadius) {
  const root = document.documentElement;
  paintCornerRadius(root, cornerRadius);
  onTestFinished(() => {
    delete root.dataset.cornerRadius;
  });
}

const corners = [
  "borderTopLeftRadius",
  "borderTopRightRadius",
  "borderBottomRightRadius",
  "borderBottomLeftRadius",
] as const;

/** The radius of each corner of what is drawn, in CSS pixels. */
export function cornersOf(element: Element, pseudo?: "::before" | "::after"): number[] {
  const style = getComputedStyle(element, pseudo);
  return corners.map((corner) => Number.parseFloat(style[corner]));
}

/**
 * The radius of each corner as it is drawn, to a tenth of a CSS pixel: at most half of the shape's
 * shorter side, which makes a circle or a pill of it.
 */
export function drawnCornersOf(element: Element): number[] {
  const { width, height } = element.getBoundingClientRect();
  return cornersOf(element).map(
    (corner) => Math.round(Math.min(corner, width / 2, height / 2) * 10) / 10,
  );
}

/** A corner this large makes a pill or a circle of anything: a round shape, by its meaning. */
const round = 9999;

/** Whether each corner of a shape is that of a circle or a pill. */
export const isRound = (element: Element) => cornersOf(element).every((corner) => corner >= round);

/** What is drawn in `root` with a rounded corner, and is not a round shape: its tag and classes. */
export function roundedCornersIn(root: Element): string[] {
  const found: string[] = [];
  for (const element of root.querySelectorAll("*")) {
    for (const pseudo of [undefined, "::before", "::after"] as const) {
      if (pseudo && getComputedStyle(element, pseudo).content === "none") continue;
      const rounded = cornersOf(element, pseudo).filter((corner) => corner > 0 && corner < round);
      if (rounded.length > 0) {
        const { tagName } = element;
        found.push(`${tagName}${pseudo ?? ""} ${rounded[0]}px ${element.getAttribute("class")}`);
      }
    }
  }
  return found;
}

/** Whether anything of an element's own shape is drawn: a fill, a border, or a ring. */
function hasShape({
  backgroundColor,
  borderTopWidth,
  borderTopStyle,
  boxShadow,
}: CSSStyleDeclaration) {
  return (
    !/(?:, 0\)|\/ 0\)|transparent)$/.test(backgroundColor) ||
    (borderTopStyle !== "none" && borderTopWidth !== "0px") ||
    boxShadow !== "none"
  );
}

/** Half of a quarter circle: how far its middle is from both sides, for a radius of 1. */
const middle = 1 - Math.SQRT1_2;

/**
 * How far the corners of what is drawn in `outer` reach out of its own rounded corners, inside its
 * border, in CSS pixels: 0 when every shape in it fits. A shape drawn over the border, as the mark of
 * a joined button is, has to fit the border's own corners. A shape that cuts off what is in it always
 * fits it.
 */
function reachesOut(outer: Element, inner: Element): number {
  const around = getComputedStyle(outer);
  const box = outer.getBoundingClientRect();
  const shape = inner.getBoundingClientRect();
  const overBorder = shape.top <= box.top && shape.bottom >= box.bottom;
  const border = overBorder ? 0 : Number.parseFloat(around.borderTopWidth);
  const outerCorners = cornersOf(outer);
  return Math.max(
    0,
    ...cornersOf(inner).map((corner, index) => {
      const atLeft = index === 0 || index === 3;
      const atTop = index < 2;
      // A pill's radius is drawn as half of its shorter side.
      const drawn = Math.min(outerCorners[index] ?? 0, box.width / 2, box.height / 2);
      const radius = Math.max(0, drawn - border);
      const own = Math.min(corner, shape.width / 2, shape.height / 2) * middle;
      const x = (atLeft ? shape.left - box.left : box.right - shape.right) - border + own;
      const y = (atTop ? shape.top - box.top : box.bottom - shape.bottom) - border + own;
      if (x >= radius || y >= radius) return 0;
      return Math.hypot(radius - x, radius - y) - radius;
    }),
  );
}

/** Each shape in `root` whose corner reaches out of the rounded shape around it, and by how much. */
export function cornersThatDoNotFit(root: Element, tolerance: number): string[] {
  const found: string[] = [];
  for (const inner of root.querySelectorAll("*")) {
    if (inner instanceof SVGElement || !hasShape(getComputedStyle(inner))) continue;
    if (inner.getBoundingClientRect().width === 0) continue;
    for (let outer = inner.parentElement; outer; outer = outer.parentElement) {
      const style = getComputedStyle(outer);
      if (style.position === "fixed" || style.overflow !== "visible") break;
      if (cornersOf(outer).every((corner) => corner === 0) || !hasShape(style)) continue;
      const out = reachesOut(outer, inner);
      if (out > tolerance) {
        found.push(
          `${out.toFixed(2)}px: ${inner.tagName} ${inner.getAttribute("class")} in ${outer.tagName} ${outer.getAttribute("class")}`,
        );
      }
      break;
    }
  }
  return found;
}
