import { sizeWindow } from "./windowSize";

/** One part of a `translate`, in pixels: a percentage is of the element's own side. */
const inPixels = (part: string, side: number) =>
  part.endsWith("%") ? (Number.parseFloat(part) / 100) * side : Number.parseFloat(part);

const isWhole = (moved: number) => Math.abs(moved - Math.round(moved)) < 0.01;

/**
 * Whether an element is drawn on whole pixels. A web engine puts what layout places on them by
 * itself, but it leaves what a transform moves where that ends: between two pixels, WebKitGTK draws
 * it as a mix of both, blurred (#437).
 */
export function isOnWholePixels(element: Element): boolean {
  let [x, y] = [0, 0];
  for (let part: Element | null = element; part; part = part.parentElement) {
    const { transform, translate } = getComputedStyle(part);
    const { width, height } = part.getBoundingClientRect();
    const [across = "0", down = "0"] = translate === "none" ? [] : translate.split(" ");
    const matrix = new DOMMatrix(transform);
    x += matrix.e + inPixels(across, width);
    y += matrix.f + inPixels(down, height);
  }
  return isWhole(x) && isWhole(y);
}

/**
 * The zooms and windows in which an element that is open is not drawn on whole pixels: some of the
 * Zoom setting's steps, in a window of an even size, of an odd one, and one that is narrower than
 * the widest dialog. Puts the window and the zoom back after.
 */
export async function betweenPixelsAt(element: () => Element): Promise<string[]> {
  const root = document.documentElement;
  const [zoomBefore, widthBefore, heightBefore] = [
    root.style.getPropertyValue("--zoom"),
    innerWidth,
    innerHeight,
  ];
  const found: string[] = [];
  try {
    for (const [width, height] of [
      [1280, 800],
      [1181, 743],
      [601, 703],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one window after the other
      await sizeWindow(width, height);
      for (const zoom of ["0.95", "1", "1.05", "1.1", "1.5"]) {
        root.style.setProperty("--zoom", zoom);
        if (!isOnWholePixels(element())) found.push(`${width}x${height} at ${zoom}`);
      }
    }
  } finally {
    if (zoomBefore) root.style.setProperty("--zoom", zoomBefore);
    else root.style.removeProperty("--zoom");
    await sizeWindow(widthBefore, heightBefore);
  }
  return found;
}
