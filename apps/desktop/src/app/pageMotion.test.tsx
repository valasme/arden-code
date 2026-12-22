import { screen } from "@testing-library/react";
import { userEvent } from "vitest/browser";

import { useLayoutStore } from "@/state/layout";
import { frameDrawn, holdMotion } from "@/test/animations";
import { everyPage, openPage } from "@/test/everyPage";

import "@/styles/global.css";

beforeEach(() => {
  useLayoutStore.setState(useLayoutStore.getInitialState());
});

/**
 * What is on the move in the page, but for a spinner, which turns until its work is done, and what
 * reduced motion leaves of a move: a hundredth of a millisecond.
 */
const moving = () => [
  ...document
    .getAnimations()
    .filter((each) => {
      const end = Number(each.effect?.getComputedTiming().endTime);
      return end !== Infinity && end > 0.01;
    })
    .map((each) => {
      const target = each.effect instanceof KeyframeEffect ? each.effect.target : null;
      return `${each.constructor.name} of ${target?.outerHTML.slice(0, 120) ?? "nothing"}`;
    }),
  // Motion draws some of its moves itself, frame by frame.
  ...[...document.querySelectorAll("[style*=transform], [style*=opacity]")]
    .filter((each) => {
      const { transform, opacity } = getComputedStyle(each);
      return transform !== "none" || opacity !== "1";
    })
    .map((each) => each.outerHTML.slice(0, 120)),
];

describe("The first paint of every page (#411)", () => {
  it.each([...everyPage, "/dev/design-system"])("does not move on %s", async (route) => {
    // Held, so whatever started to move at any time since would still be there.
    await holdMotion();

    await openPage(route, { reduceMotion: "off" });

    expect(moving()).toEqual([]);
  });
});

describe("With reduced motion (#411)", () => {
  it.each([
    ["a button", () => screen.getByRole("button", { name: "Secondary" })],
    ["a switch", () => screen.getAllByRole("switch")[0]!],
    ["a radio button", () => screen.getByRole("radio", { name: "Not checked" })],
    ["a joined choice", () => screen.getByRole("radio", { name: "Dark" })],
    ["a line that opens", () => screen.getAllByText("Thinking")[0]!],
    ["a button that copies", () => screen.getAllByRole("button", { name: "Copy code" })[0]!],
    ["a changed file", () => document.querySelector("[aria-expanded] > [data-chevron]")!],
  ])("does not move %s", async (_, control) => {
    await openPage("/dev/design-system", { reduceMotion: "on" });
    await holdMotion();

    // A real click, with the pointer over it, so what answers the pointer does.
    await userEvent.click(control());
    await frameDrawn();

    expect(moving()).toEqual([]);
  });
});
