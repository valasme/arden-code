import { page } from "vitest/browser";

/**
 * Sizes the window, and waits until the page has heard of it. `page.viewport` alone can be done
 * before the browser sends `resize`, and Motion slides nothing for 250ms after the window's width
 * changes: a test that draws the app in between finds a slide missing.
 */
export async function sizeWindow(width: number, height: number): Promise<void> {
  if (window.innerWidth === width && window.innerHeight === height) return;
  const heard = new Promise<void>((resolve) => {
    const hear = () => {
      // The `resize` of the size before can still be on its way.
      if (window.innerWidth !== width || window.innerHeight !== height) return;
      window.removeEventListener("resize", hear);
      resolve();
    };
    window.addEventListener("resize", hear);
  });
  await page.viewport(width, height);
  await heard;
}
