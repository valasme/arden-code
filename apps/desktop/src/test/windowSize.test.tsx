import { page } from "vitest/browser";

import { sizeWindow } from "./windowSize";

describe("sizeWindow", () => {
  it("is done once the page has heard of the new size", async () => {
    const heard: number[] = [];
    const hear = () => heard.push(window.innerWidth);
    window.addEventListener("resize", hear);
    onTestFinished(() => {
      window.removeEventListener("resize", hear);
    });
    await page.viewport(900, 700);

    const sizes = [1280, 520, 1000, 400, 1280];
    for (const width of sizes) {
      // oxlint-disable-next-line no-await-in-loop -- one size after the other
      await sizeWindow(width, 800);
      expect(heard.at(-1)).toBe(width);
    }
  });

  it("does not wait for a change when the window has that size", async () => {
    await sizeWindow(1000, 700);
    await sizeWindow(1000, 700);

    expect(window.innerWidth).toBe(1000);
  });
});
