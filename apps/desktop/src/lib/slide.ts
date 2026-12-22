/** What of an element slides, and at which pace: the classes of everything `slide` moves. */
export const slides = "transition-[translate] duration-(--motion-travel-duration) ease-travel";

/** Puts an element in its place at once. */
export function stopSliding(element: HTMLElement) {
  element.style.transitionProperty = "none";
  element.style.translate = "";
}

/**
 * Slides an element to the place it has just been given, `x` pixels to the right of its last one and
 * `y` under it, from where it is drawn, so one on its way turns around there (ADR 0110). Only
 * `translate` moves, which lays nothing out. Says whether it arrived: another slide can take over.
 */
export async function slide(
  element: HTMLElement,
  { x = 0, y = 0 }: { x?: number; y?: number },
): Promise<boolean> {
  const [drawnX = 0, drawnY = 0] = getComputedStyle(element)
    .translate.split(" ")
    .map((length) => Number.parseFloat(length) || 0);
  stopSliding(element);
  // With reduced motion there is not even a frame of where it was.
  if (document.documentElement.dataset["motion"] === "reduce") return true;
  element.style.translate = `${drawnX - x}px ${drawnY - y}px`;
  // Read, so the browser has a place to start from.
  void getComputedStyle(element).translate;
  element.style.transitionProperty = "";
  element.style.translate = "";
  const moves = await Promise.allSettled(element.getAnimations().map((each) => each.finished));
  return moves.every((move) => move.status === "fulfilled");
}
