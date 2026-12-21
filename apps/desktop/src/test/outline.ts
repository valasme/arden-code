import { trackFocusSource } from "@/lib/focusSource";

/** Follows what moves the focus until the test ends, as main.tsx does for the whole app. */
export function followFocusSource() {
  const stop = trackFocusSource(document);
  onTestFinished(() => {
    stop();
    delete document.documentElement.dataset["focusBy"];
  });
}

/**
 * Checks that all of the focus outline of `element` is drawn inside `region`: a region at the
 * window's edge cuts off what is drawn past it.
 */
export function expectWholeOutline(element: Element, region: Element) {
  const { outlineStyle, outlineWidth, outlineOffset } = getComputedStyle(element);
  expect(outlineStyle).toBe("solid");
  const reach = parseFloat(outlineWidth) + parseFloat(outlineOffset);
  const box = element.getBoundingClientRect();
  const room = region.getBoundingClientRect();
  expect(box.left - reach, "the left side").toBeGreaterThanOrEqual(room.left);
  expect(box.top - reach, "the top").toBeGreaterThanOrEqual(room.top);
  expect(box.right + reach, "the right side").toBeLessThanOrEqual(room.right);
  expect(box.bottom + reach, "the bottom").toBeLessThanOrEqual(room.bottom);
}
