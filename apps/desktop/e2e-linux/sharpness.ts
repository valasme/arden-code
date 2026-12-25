import type { Session } from "./webdriver";

/**
 * How sharp the element is drawn: the mean square of the step from each pixel to the next one across,
 * and to the next one down. Drawn between two pixels, each is a mix of both, with smaller steps.
 */
export async function sharpness(session: Session, selector: string) {
  return session.runAsync<{ across: number; down: number }>(
    `const [selector, png, done] = arguments;
     const box = document.querySelector(selector).getBoundingClientRect();
     const bytes = Uint8Array.from(atob(png), (each) => each.charCodeAt(0));
     createImageBitmap(new Blob([bytes], { type: "image/png" })).then((image) => {
       const scale = image.width / innerWidth;
       const [width, height] = [box.width, box.height].map((side) => Math.floor(side * scale));
       const canvas = Object.assign(document.createElement("canvas"), { width, height });
       const context = canvas.getContext("2d");
       context.drawImage(image, -Math.round(box.left * scale), -Math.round(box.top * scale));
       const { data } = context.getImageData(0, 0, width, height);
       const green = (x, y) => data[(y * width + x) * 4 + 1];
       let [across, down] = [0, 0];
       for (let y = 0; y < height - 1; y += 1) {
         for (let x = 0; x < width - 1; x += 1) {
           across += (green(x + 1, y) - green(x, y)) ** 2;
           down += (green(x, y + 1) - green(x, y)) ** 2;
         }
       }
       done({ across: across / (width * height), down: down / (width * height) });
     });`,
    selector,
    await session.screenshot(),
  );
}

/** Holds the open element on whole pixels, where it is drawn as sharp as it can be. */
export async function holdOnWholePixels(session: Session, selector: string) {
  await session.run(
    `const element = document.querySelector(arguments[0]);
     const { left, top } = element.getBoundingClientRect();
     const parent = getComputedStyle(element).position === "fixed" ? {left:0,top:0} : element.offsetParent.getBoundingClientRect();
     Object.assign(element.style, {
       inset: "auto", left: (Math.round(left) - parent.left) + "px", top: (Math.round(top) - parent.top) + "px",
       margin: "0", translate: "none",
     });`,
    selector,
  );
}

/**
 * The least of its best sharpness an element at rest has. One between two pixels had 0.26 to 0.41 of
 * it, across or down. One on whole pixels had 0.88 to 1.05: its letters can still start between two
 * pixels across, as any text does, and each is drawn a little sharper or softer for it.
 */
export const SHARP = 0.6;
