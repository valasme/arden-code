import type { Frame, Page } from "@playwright/test";
import { PlaywrightBrowserProvider } from "@vitest/browser-playwright";
import type { BrowserProviderOption } from "vitest/node";

/** The iframe the page runs its test file in. Vitest marks it, and removes it before it adds the next. */
async function testFrame(page: Page): Promise<Frame> {
  const iframe = await page.locator('iframe[data-vitest="true"]').elementHandle();
  try {
    const frame = await iframe.contentFrame();
    if (!frame) throw new Error("The iframe of the test file has no frame.");
    return frame;
  } finally {
    // The page outlives the test file, and a handle would keep the file's document in memory.
    await iframe.dispose();
  }
}

/**
 * Makes Vitest's Playwright provider find a test file's iframe through the page, before a click or a
 * key press. Vitest 5.1.2 looks for it by name in Playwright's list of frames, which can be behind on
 * a busy machine, and then a file's first click or key press fails (#415):
 *
 * - "Frame was detached": the list still has the last file's iframe, which has the same name.
 *   https://github.com/vitest-dev/vitest/issues/11876
 * - 'Cannot find "vitest-iframe" on the page': the list has this file's iframe, but not its name yet.
 *   https://github.com/vitest-dev/vitest/issues/11928
 *
 * The page itself always has the right one. Remove this file, its test and its use in vite.config.ts
 * when we move to a stable Vitest that has a fix for both issues; 5.2.0-beta.3 has none. Unlike a
 * pnpm patch, this does not fail with another version, so look at both issues when upgrading Vitest.
 */
export function findingTestFrameThroughPage(
  provider: BrowserProviderOption,
): BrowserProviderOption {
  return {
    ...provider,
    providerFactory(project) {
      const created = provider.providerFactory(project);
      if (!(created instanceof PlaywrightBrowserProvider)) {
        throw new Error("Only Vitest's Playwright provider looks for the test iframe by name.");
      }
      const commandsContext = created.getCommandsContext.bind(created);
      created.getCommandsContext = (sessionId) => {
        const context = commandsContext(sessionId);
        return Object.assign(context, { frame: () => testFrame(context.page) });
      };
      return created;
    },
  };
}
