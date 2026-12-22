import { cleanup, screen, waitFor } from "@testing-library/react";
import { page } from "vitest/browser";

import { useLayoutStore } from "@/state/layout";
import { everyPage, openPage } from "@/test/everyPage";

import "@/styles/global.css";

/** The window's sizes: the smallest one, one where all fits, a usual one and a wide one. */
const windows = [
  [500, 560],
  [760, 700],
  [1280, 800],
  [1920, 1080],
] as const;

/** Where the title of `route` starts at each size of the window. */
async function titleOn(route: string, zoom: number) {
  await openPage(route, { zoom });
  const title = screen.getByRole("heading", { level: 1 });
  const places: string[] = [];
  for (const [width, height] of windows) {
    // oxlint-disable-next-line no-await-in-loop -- one window size at a time
    await page.viewport(width, height);
    // oxlint-disable-next-line no-await-in-loop
    await waitFor(() => {
      expect(useLayoutStore.getState().room).toBe(width - 2);
    });
    const { left, top } = title.getBoundingClientRect();
    places.push(`${width}: ${Math.round(left)}, ${Math.round(top)}`);
  }
  // The test browser's scrollbars take no room, so the style that keeps their room is read instead:
  // without it the title moves aside on a page long enough to scroll.
  const gutter = getComputedStyle(screen.getByRole("main")).scrollbarGutter;
  cleanup();
  return { places, gutter };
}

describe("the pages beside the session view (#408)", () => {
  beforeEach(() => {
    useLayoutStore.setState(useLayoutStore.getInitialState());
  });

  it.each([100, 200])("start their titles at the same place, at %s% zoom", async (zoom) => {
    const settings = await titleOn("/settings/appearance", zoom);

    expect(settings.gutter).toBe("stable");
    expect(await titleOn("/plugins/installed", zoom), "Plugins").toEqual(settings);
    expect(await titleOn("/claude/memory", zoom), "Claude Code").toEqual(settings);
    expect(await titleOn("/archived", zoom), "Archived sessions").toEqual(settings);
  });

  it.each(everyPage)(
    "run nothing off the side in the smallest window at 200%, on %s",
    async (route) => {
      await openPage(route, { zoom: 200 });
      await page.viewport(500, 560);
      await waitFor(() => {
        expect(useLayoutStore.getState().room).toBe(498);
      });

      const main = screen.getByRole("main");
      expect(main.scrollWidth - main.clientWidth).toBeLessThanOrEqual(1);
    },
  );
});
