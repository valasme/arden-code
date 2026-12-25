import { expect, test } from "@playwright/test";

import { follow, launchApp, until } from "./fixtures";
import { sharpness, holdOnWholePixels, SHARP } from "./sharpness";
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
            const atRest = await sharpness(session, theDialog);
            await holdOnWholePixels(session, theDialog);
            const held = await sharpness(session, theDialog);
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
