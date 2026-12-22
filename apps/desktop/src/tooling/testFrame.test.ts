import { type Browser, chromium, type Page } from "@playwright/test";
import { PlaywrightBrowserProvider } from "@vitest/browser-playwright";
import type { TestProject } from "vitest/node";

import viteConfig from "../../vite.config";

/** The part of a Vitest project its Playwright provider reads before it opens a page. */
const project: TestProject = Object.create({
  config: { browser: { name: "chromium" } },
  browser: { registerCommand: () => {} },
});

/** The provider the component tests run with, as vite.config.ts sets it up. */
function componentTestsProvider(): PlaywrightBrowserProvider {
  const { test } = viteConfig({ command: "serve", mode: "test" });
  for (const candidate of test?.projects ?? []) {
    if (typeof candidate !== "object" || !("test" in candidate)) continue;
    if (candidate.test?.name !== "components") continue;
    const provider = candidate.test.browser?.provider?.providerFactory(project);
    if (provider instanceof PlaywrightBrowserProvider) return provider;
  }
  throw new Error("vite.config.ts runs no component tests with Playwright.");
}

let browser: Browser;
// Chromium starts in 0.1 s on its own, but here it shares the CPU with the component tests. On
// Windows CI, closing it took more than the 10 s a hook gets by default.
beforeAll(async () => {
  browser = await chromium.launch();
}, 60_000);
afterAll(() => browser.close(), 60_000);

/** A page that runs test files, and what Vitest hands a click or a key press in it. */
async function openTestPage() {
  const provider = componentTestsProvider();
  onTestFinished(() => provider.close());
  const page = await browser.newPage();
  provider.pages.set("session", page);
  return { page, command: provider.getCommandsContext("session") };
}

/** The iframe of a test file, as Vitest adds it to the page: they all have the same name. */
const iframe = (source: string) =>
  `<iframe name="vitest-iframe" data-vitest="true" ${source}></iframe>`;

/** Replaces what is on the page, without waiting for an iframe in it to load. */
const show = (page: Page, html: string) =>
  page.evaluate((content) => {
    document.body.innerHTML = content;
  }, html);

// Before a click or a key press, Vitest looks for the iframe of the test file, and Playwright can be
// behind on what the page did (#415).
describe("The iframe a click or a key press goes to", () => {
  it("is this file's, when Playwright has not heard yet that the last file's is gone", async () => {
    const { page, command } = await openTestPage();
    await page.setContent(iframe('srcdoc="the last file"'));

    // Playwright hears of this only once the test waits for something, so the lookup starts with the
    // last file's iframe still on Playwright's list.
    const replaced = show(page, iframe('srcdoc="this file"'));
    const frame = await command.frame();
    await replaced;

    expect(await frame.getByText("file").textContent()).toBe("this file");
  });

  it("is found when Playwright knows of it, but not of its name yet", async () => {
    const { page, command } = await openTestPage();
    // Playwright learns an iframe's name when its document arrives, and this one never does.
    await page.route("http://localhost/this-file", () => {});
    await show(page, iframe('src="http://localhost/this-file"'));
    const [, unnamed] = page.frames();
    expect(unnamed?.name()).toBe("");

    expect(await command.frame()).toBe(unnamed);
  });
});
