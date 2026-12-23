import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";

import { useLayoutStore } from "@/state/layout";
import { cornersOf, cornersThatDoNotFit, isRound, roundedCornersIn } from "@/test/corners";
import { everyPage, openPage } from "@/test/everyPage";

import "@/styles/global.css";

beforeEach(() => {
  useLayoutStore.setState(useLayoutStore.getInitialState());
});

const designSystem = "/dev/design-system";

/** Waits for what a press opened, and checks that nothing on the page has a rounded corner. */
async function squareOnce(opened: Promise<HTMLElement>) {
  await opened;
  expect(roundedCornersIn(document.body)).toEqual([]);
}

describe("every page with a corner radius of None (#407)", () => {
  it.each([...everyPage, designSystem])("has square corners on %s", async (route) => {
    await openPage(route, { cornerRadius: "none" });

    expect(roundedCornersIn(document.body)).toEqual([]);
  });

  it("has square sliders in Appearance (#432)", async () => {
    await openPage("/settings/appearance", { cornerRadius: "none" });

    const parts = [
      ...document.querySelectorAll(
        "[data-slot=slider-track], [data-slot=slider-range], [data-slot=slider-thumb]",
      ),
    ];

    expect(parts).toHaveLength(6);
    expect(parts.flatMap((part) => cornersOf(part)).filter((corner) => corner > 0)).toEqual([]);
  });

  it("has square corners in what opens over a page", async () => {
    const user = userEvent.setup();
    await openPage(designSystem, { cornerRadius: "none" });

    await user.hover(screen.getByRole("button", { name: "Inspector" }));
    await squareOnce(screen.findByRole("tooltip"));

    await user.click(screen.getByRole("button", { name: "Error" }));
    await squareOnce(screen.findByText("Something went wrong (ARD-APP-001)"));

    await user.click(screen.getByRole("button", { name: "Model: Opus" }));
    await squareOnce(screen.findByRole("menu"));
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("combobox", { name: "A list of choices" }));
    await squareOnce(screen.findByRole("listbox"));
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "Rewind dialog" }));
    await squareOnce(screen.findByRole("alertdialog"));
    await user.keyboard("{Escape}");

    await user.keyboard("{Control>}k{/Control}");
    await squareOnce(screen.findByRole("dialog"));
    // The palette and the toast outlive the page: left open, they would cover the next test's.
    await user.keyboard("{Escape}");
    toast.dismiss();
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });
});

describe("every page with a corner radius of Large (#407)", () => {
  it.each([...everyPage, designSystem])("has corners that fit each other on %s", async (route) => {
    await openPage(route, { cornerRadius: "large" });

    expect(cornersThatDoNotFit(document.body, 0.5)).toEqual([]);
  });
});

describe("what is round by its meaning (#407)", () => {
  it.each(["none", "small", "large"] as const)("stays round at %s", async (cornerRadius) => {
    await openPage(designSystem, { cornerRadius });

    const shapes = [
      ...document.querySelectorAll(
        "[data-slot=switch], [data-slot=switch-thumb], [data-slot=radio-group-item]",
      ),
    ];

    expect(shapes.length).toBeGreaterThan(6);
    expect(shapes.filter((shape) => !isRound(shape))).toEqual([]);
  });
});
