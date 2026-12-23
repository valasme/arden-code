import { expect, test } from "@playwright/test";

import { follow, launchApp, until } from "./fixtures";
import type { Session } from "./webdriver";

const theDialog = '[data-slot="dialog-content"]';

/** Clicks the first button whose words start with these, and waits for the dialog it opens to rest. */
async function open(session: Session, button: string) {
  await until(
    () =>
      session.run<boolean>(
        `const button = [...document.querySelectorAll("button")].find((each) =>
           each.textContent.trim().startsWith(arguments[0]));
         button?.click();
         return button !== undefined;`,
        button,
      ),
    `the button ${button}`,
  );
  await until(
    () =>
      session.run<boolean>(
        `const dialog = document.querySelector(arguments[0]);
         const scrim = document.querySelector('[data-slot="dialog-overlay"]');
         return [dialog, scrim].every((each) => each !== null &&
           getComputedStyle(each).opacity === "1" && each.getAnimations().length === 0);`,
        theDialog,
      ),
    `the dialog of ${button} at rest`,
  );
}

/** Closes the dialog with a click beside it, or with its first button, for a confirmation. */
async function close(session: Session) {
  await session.run(
    `const beside = document.querySelector('[data-slot="dialog-overlay"]');
     const confirmation = document.querySelector(arguments[0] + '[role="alertdialog"] button');
     (confirmation ?? beside).click();`,
    theDialog,
  );
  await until(async () => (await session.find(theDialog)) === undefined, "the dialog to close");
}

/**
 * How sharp the dialog is drawn: the mean square of the step from each pixel to the next one across,
 * and to the next one down. Drawn between two pixels, each is a mix of both, with smaller steps.
 */
async function sharpness(session: Session) {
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
    theDialog,
    await session.screenshot(),
  );
}

/** Holds the open dialog on whole pixels, where it is drawn as sharp as it can be. */
async function holdOnWholePixels(session: Session) {
  await session.run(
    `const dialog = document.querySelector(arguments[0]);
     const { left, top } = dialog.getBoundingClientRect();
     Object.assign(dialog.style, {
       inset: "auto", left: Math.round(left) + "px", top: Math.round(top) + "px",
       margin: "0", translate: "none",
     });`,
    theDialog,
  );
}

/**
 * The least of its best sharpness a dialog at rest has. One between two pixels had 0.26 to 0.41 of
 * it, across or down. One on whole pixels had 0.88 to 1.05: its letters can still start between two
 * pixels across, as any text does, and each is drawn a little sharper or softer for it.
 */
const SHARP = 0.6;

test.describe("Dialogs on Linux", () => {
  // WebKitGTK draws what a transform puts between two pixels as a mix of both, its text too. Chromium
  // keeps the text sharp, so only this engine can tell (#437).
  for (const { name, address, button } of [
    { name: "a confirmation", address: "/settings/advanced", button: "Reset…" },
    { name: "the command palette", address: "/settings/general", button: "Search or run" },
  ]) {
    test(`${name} is drawn sharp at any zoom, in any window`, async () => {
      const app = await launchApp();
      try {
        const { session } = app;
        await follow(session, "/settings/general");
        await follow(session, address);

        const blurred = [];
        for (const [width, height] of [
          [1280, 800],
          [601, 743],
        ] as const) {
          /* oxlint-disable no-await-in-loop -- one window and one dialog at a time */
          await session.resize(width, height);
          for (const zoom of ["0.95", "1", "1.05", "1.1"]) {
            // As the Zoom setting does (lib/appearance.ts).
            await session.run(
              `document.documentElement.style.setProperty("--zoom", arguments[0]);`,
              zoom,
            );
            await open(session, button);
            const atRest = await sharpness(session);
            await holdOnWholePixels(session);
            const held = await sharpness(session);
            const across = atRest.across / held.across;
            const down = atRest.down / held.down;
            const size = await session.run<string>(`return innerWidth + "x" + innerHeight;`);
            if (Math.min(across, down) < SHARP) blurred.push({ size, zoom, across, down });
            await close(session);
          }
          /* oxlint-enable no-await-in-loop */
        }

        expect(blurred).toEqual([]);
      } finally {
        await app.close();
      }
    });
  }
});
