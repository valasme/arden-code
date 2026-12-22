import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import { useLayoutStore } from "@/state/layout";
import { expectSoundStructure } from "@/test/axe";
import { everyPage, openPage } from "@/test/everyPage";

import "@/styles/global.css";

/** A tooltip is in no landmark, and stays on the page while it fades out. */
function tooltipsGone() {
  return waitFor(() => {
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
}

describe("each page's landmarks and headings (#400)", () => {
  beforeEach(() => {
    useLayoutStore.setState(useLayoutStore.getInitialState());
  });

  it.each(everyPage)("lead to everything on %s, each once", async (route) => {
    await openPage(route);

    await expectSoundStructure();
  });

  it("lead to everything in a session with Changes open", async () => {
    const user = userEvent.setup();
    await openPage("/session/session-1");
    await user.click(screen.getByRole("button", { name: "Inspector" }));
    await user.click(
      await within(screen.getByRole("complementary", { name: "Inspector" })).findByRole("button", {
        name: "Changed src/slider.tsx",
      }),
    );
    // A click from a script counts as focus from the keyboard, so the first one opened its tooltip.
    await tooltipsGone();

    await expectSoundStructure();
  });

  it("lead to everything while Changes covers the session in the smallest window", async () => {
    const user = userEvent.setup();
    await openPage("/session/session-1");
    await page.viewport(500, 560);
    // Until the app has taken the new size, the window would shrink after the inspector opened,
    // which closes it (#398).
    await waitFor(() => {
      expect(useLayoutStore.getState().room).toBeLessThanOrEqual(500);
    });
    await user.keyboard("{Control>}j{/Control}");
    await screen.findByRole("button", { name: "Close the inspector" });
    // The focus moved to the inspector's first button and opened its tooltip, which Escape closes.
    await user.keyboard("{Escape}");
    await tooltipsGone();

    await expectSoundStructure({ covered: true });
  });
});
