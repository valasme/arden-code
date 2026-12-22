import { opening } from "./motion";

/** The pace of what opens and closes, as `element.animate` takes it. */
const pace = {
  duration: opening.duration * 1000,
  easing: `cubic-bezier(${opening.ease.join(", ")})`,
};

const reduced = () => document.documentElement.dataset["motion"] === "reduce";

/**
 * Lets an element that takes the place of a taller one, `from` pixels high, settle to its own height
 * while it fades in (ADR 0110), so what is under it moves up with it rather than jumping. As the old
 * one is gone at once, the new one is never quite clear.
 */
export function settle(element: HTMLElement, from: number) {
  if (reduced()) return;
  element.animate(
    [
      { minHeight: `${from}px`, opacity: 0.2 },
      { minHeight: `${element.getBoundingClientRect().height}px`, opacity: 1 },
    ],
    pace,
  );
}

/**
 * Lets an element that has just come into the page open to its height while it fades in (ADR 0110),
 * so what is under it moves down with it rather than jumping. It starts with no height at all, the
 * room its parent keeps between its parts taken off too. It is never quite clear: what it says is
 * there from the first frame.
 */
export function openInPlace(element: HTMLElement) {
  if (reduced()) return;
  const { height } = getComputedStyle(element);
  const gap = element.parentElement ? getComputedStyle(element.parentElement).rowGap : "normal";
  element.animate(
    [
      {
        height: "0px",
        marginBlock: `0px ${gap === "normal" ? "0px" : `-${gap}`}`,
        paddingBlock: "0px",
        borderBlockWidth: "0px",
        overflow: "clip",
        opacity: 0.2,
      },
      { height, overflow: "clip" },
    ],
    pace,
  );
}
