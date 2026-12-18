import { encodeBmp } from "./bmp.ts";

describe("encodeBmp", () => {
  // A 3 x 2 image: top row red, green, blue; bottom row white, black, gray. 3 pixels of 3 bytes
  // make 9 bytes per row, which BMP pads to 12.
  const rgba = Uint8Array.from([
    255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255, 0, 0, 0, 255, 128, 128, 128,
    255,
  ]);
  const bmp = encodeBmp({ width: 3, height: 2, pixels: rgba });
  const view = new DataView(bmp.buffer, bmp.byteOffset, bmp.byteLength);

  it("has the BMP signature and the right sizes", () => {
    expect(String.fromCharCode(bmp[0] ?? 0, bmp[1] ?? 0)).toBe("BM");
    expect(view.getUint32(2, true)).toBe(bmp.length);
    expect(bmp.length).toBe(54 + 12 * 2);
    expect(view.getInt32(18, true)).toBe(3);
    expect(view.getInt32(22, true)).toBe(2);
    expect(view.getUint16(28, true)).toBe(24);
  });

  it("stores rows bottom-up with pixels in blue, green, red order", () => {
    const pixelData = view.getUint32(10, true);

    // First stored row is the bottom row: white, black, gray.
    expect(Array.from(bmp.slice(pixelData, pixelData + 9))).toEqual([
      255, 255, 255, 0, 0, 0, 128, 128, 128,
    ]);
    // Second stored row is the top row: red, green, blue.
    const top = pixelData + 12;
    expect(Array.from(bmp.slice(top, top + 9))).toEqual([0, 0, 255, 0, 255, 0, 255, 0, 0]);
  });
});

describe("encodeBmp, given an image that does not hold together (F-348)", () => {
  it("refuses a size that is not a whole number of pixels above zero", () => {
    for (const [width, height] of [
      [0, 2],
      [2, -1],
      [1.5, 2],
      [Number.NaN, 2],
    ]) {
      expect(() =>
        encodeBmp({ width: width ?? 0, height: height ?? 0, pixels: new Uint8Array(16) }),
      ).toThrow("a bitmap is a whole number of pixels above zero");
    }
  });

  it("refuses pixels that are not four bytes for each pixel of its size", () => {
    expect(() => encodeBmp({ width: 2, height: 2, pixels: new Uint8Array(15) })).toThrow(
      "a 2 × 2 bitmap needs 16 bytes of RGBA, not 15",
    );
  });
});
