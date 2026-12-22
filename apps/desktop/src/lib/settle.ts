import { opening } from "./motion";

/**
 * Lets an element that takes the place of a taller one, `from` pixels high, settle to its own height
 * while it fades in (ADR 0110), so what is under it moves up with it rather than jumping. As the old
 * one is gone at once, the new one is never quite clear.
 */
export function settle(element: HTMLElement, from: number) {
  if (document.documentElement.dataset["motion"] === "reduce") return;
  element.animate(
    [
      { minHeight: `${from}px`, opacity: 0.2 },
      { minHeight: `${element.getBoundingClientRect().height}px`, opacity: 1 },
    ],
    { duration: opening.duration * 1000, easing: `cubic-bezier(${opening.ease.join(", ")})` },
  );
}
