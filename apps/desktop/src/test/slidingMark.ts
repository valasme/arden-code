/** Where an element is drawn. */
export function boxOf(element: Element) {
  const { left, right, top, bottom } = element.getBoundingClientRect();
  return { left, right, top, bottom };
}

/** Where the one mark in a part of the page (components/ui/sliding-mark.tsx) is drawn. */
export function mark(part: Element = document.body) {
  const marks = part.querySelectorAll("[data-slot=sliding-mark]");
  expect(marks).toHaveLength(1);
  return boxOf(marks[0] ?? document.body);
}

/**
 * Where the mark is drawn on each frame, until it rests on an element or 3s have gone. Motion moves it
 * frame by frame, at most 40ms of its move each, so a move is drawn on a few frames however slowly
 * they come.
 */
export async function markUntilOn(element: () => Element, part?: Element) {
  const drawn: ReturnType<typeof boxOf>[] = [];
  const end = performance.now() + 3000;
  while (performance.now() < end) {
    // oxlint-disable-next-line no-await-in-loop -- one look on each frame
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const [now, there] = [mark(part), boxOf(element())];
    drawn.push(now);
    if (Math.abs(now.left - there.left) < 0.01 && Math.abs(now.top - there.top) < 0.01) break;
  }
  return drawn;
}
