import { appIconSvg, markIconSvg } from "./icons.ts";
import { rasterize } from "./test-utils.ts";

/** Share of the drawn pixels that are neither solid nor empty, that is, blurry. */
function blurriness(svg: string, size: number): number {
  const { pixels } = rasterize(svg, size);
  let drawn = 0;
  let blurry = 0;
  for (let i = 3; i < pixels.length; i += 4) {
    const alpha = pixels[i] ?? 0;
    if (alpha === 0) continue;
    drawn++;
    if (alpha < 250) blurry++;
  }
  return blurry / drawn;
}

describe("markIconSvg", () => {
  it("draws the mark inside the icon, without touching the edges of large icons", () => {
    const { pixels, width } = rasterize(markIconSvg(256), 256);
    const alphaAt = (x: number, y: number) => pixels[(y * width + x) * 4 + 3] ?? 0;

    expect(alphaAt(0, 0)).toBe(0);
    expect(alphaAt(255, 255)).toBe(0);
    expect(alphaAt(128, 128)).toBe(255); // the middle cell
  });

  it("snaps the grid to whole pixels at small sizes, so the icons stay sharp", () => {
    for (const size of [16, 20, 24, 32]) {
      // The same mark scaled smoothly, for comparison.
      const smooth = markIconSvg(size, { snap: false });
      const snapped = markIconSvg(size);

      expect(blurriness(snapped, size), `${size}px`).toBeLessThan(blurriness(smooth, size) * 0.6);
    }
  });

  it("keeps the whole mark visible at 16 px", () => {
    const { pixels, width } = rasterize(markIconSvg(16), 16);
    const solid = (x: number, y: number) => (pixels[(y * width + x) * 4 + 3] ?? 0) > 200;
    let drawn = 0;
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) if (solid(x, y)) drawn++;

    // The checkerboard covers 7 of 15 cells, about 47% of the mark's box (which is 15 x 15 here).
    expect(drawn).toBeGreaterThan(90);
    expect(drawn).toBeLessThan(140);
  });
});

/** The color of a pixel, as [r, g, b, a]. */
function pixelAt(svg: string, size: number, x: number, y: number): number[] {
  const { pixels, width } = rasterize(svg, size);
  const at = (y * width + x) * 4;
  return Array.from(pixels.subarray(at, at + 4));
}

/** How many pixels of an icon are neither the tile nor the mark, nor a clear corner: blends of the two. */
function blended(svg: string, size: number): number {
  const { pixels } = rasterize(svg, size);
  let count = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if ((pixels[i + 3] ?? 0) < 250) continue;
    const red = pixels[i] ?? 0;
    // The tile is 28 in red and the mark 234: anything well between is a blend of the two.
    if (red > 60 && red < 200) count++;
  }
  return count;
}

describe("appIconSvg (#213)", () => {
  it("draws the orange mark on a dark tile with rounded corners", () => {
    const icon = appIconSvg(256);

    expect(pixelAt(icon, 256, 0, 0)[3], "a rounded corner").toBe(0);
    expect(pixelAt(icon, 256, 128, 3), "the tile at its edge").toEqual([0x1c, 0x1c, 0x1c, 255]);
    expect(pixelAt(icon, 256, 128, 128), "the middle cell").toEqual([0xea, 0x90, 0x61, 255]);
  });

  it("keeps the mark on whole pixels at small sizes: only its cells' rounded corners blend", () => {
    for (const size of [16, 20, 24, 32]) {
      // Seven cells with four rounded corners each, one pixel apiece; every straight edge is crisp.
      expect(blended(appIconSvg(size), size), `${size}px`).toBeLessThanOrEqual(7 * 4);
    }
    // The measure sees blur: the same mark drawn smoothly blends far more.
    expect(blended(appIconSvg(32, { snap: false }), 32)).toBeGreaterThan(7 * 4);
  });

  it("keeps the whole mark visible at 16 px, with the tile around it", () => {
    const { pixels } = rasterize(appIconSvg(16), 16);
    let mark = 0;
    for (let i = 0; i < pixels.length; i += 4) if ((pixels[i] ?? 0) > 200) mark++;

    // 7 cells of 3 by 2 px, each with its corners blended into the tile.
    expect(mark).toBeGreaterThanOrEqual(20);
    expect(mark).toBeLessThanOrEqual(42);
  });
});

/** Every number in an SVG, so none can be NaN or Infinity. */
const numbersIn = (svg: string) =>
  svg.match(/-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?|NaN|Infinity/gu) ?? [];

describe("Icons too small for the pixel grid (F-250)", () => {
  it("are drawn smoothly when a whole-pixel cell does not fit, with every coordinate a number", () => {
    for (const size of [1, 2, 3, 4, 5, 6, 8, 9]) {
      for (const svg of [markIconSvg(size), appIconSvg(size)]) {
        expect(
          numbersIn(svg).filter((value) => !Number.isFinite(Number(value))),
          `${size} px`,
        ).toEqual([]);
      }
    }
  });

  it("are refused at a size that is not a whole number of pixels above zero", () => {
    for (const size of [0, -16, 15.5, Number.NaN]) {
      expect(() => markIconSvg(size), String(size)).toThrow("an icon is a whole number of pixels");
      expect(() => appIconSvg(size), String(size)).toThrow("an icon is a whole number of pixels");
    }
  });
});
