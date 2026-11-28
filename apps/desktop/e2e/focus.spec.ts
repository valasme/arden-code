import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";

const outlineOf = (target: Locator) =>
  target.evaluate((element) => getComputedStyle(element).outlineStyle);

/** Moves the real pointer to the middle of a control and clicks there. */
async function clickWithMouse(page: Page, target: Locator) {
  const box = await target.boundingBox();
  if (!box) throw new Error("the control is not on screen");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

/**
 * The web engine counts the message box, focused at launch or by a click, as keyboard focus and
 * carries that into the menu a script focuses next. Only the real app at launch shows it (#209).
 */
test.describe("the focus outline in the real app", () => {
  test("a menu opened with the mouse right after launch outlines none of its rows", async ({
    appPage,
  }) => {
    const message = appPage.getByRole("textbox", { name: "Message" });
    await expect(message).toBeFocused();
    expect(await outlineOf(appPage.locator("[data-message-frame]"))).toBe("none");

    await clickWithMouse(appPage, appPage.getByRole("button", { name: /^Agent/ }));
    const row = appPage.getByRole("menuitemradio").last();
    const box = await row.boundingBox();
    if (!box) throw new Error("the menu's row is not on screen");
    await appPage.mouse.move(box.x + 20, box.y + box.height / 2, { steps: 4 });

    await expect(row).toBeFocused();
    expect(await outlineOf(row)).toBe("none");
  });

  test("clicking the message box draws no outline around it", async ({ appPage }) => {
    // First away from the box, near the session view's corner, so the click moves the focus.
    const main = await appPage.getByRole("main").boundingBox();
    if (!main) throw new Error("the session view is not on screen");
    await appPage.mouse.click(main.x + 16, main.y + 16);
    await expect(appPage.getByRole("textbox", { name: "Message" })).not.toBeFocused();
    await clickWithMouse(appPage, appPage.getByRole("textbox", { name: "Message" }));

    await expect(appPage.getByRole("textbox", { name: "Message" })).toBeFocused();
    expect(await outlineOf(appPage.locator("[data-message-frame]"))).toBe("none");
  });
});
