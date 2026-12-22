import { screen, within } from "@testing-library/react";
import { userEvent } from "vitest/browser";

import { useLayoutStore } from "@/state/layout";
import { frameDrawn, holdMotion, moveOf, movesOf } from "@/test/animations";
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

const sidebar = () => screen.getByRole("complementary", { name: "Sidebar" });
const open = async (page: string) => {
  await userEvent.click(within(sidebar()).getByRole("link", { name: new RegExp(`^${page}`) }));
};
const heading = (name: string) => screen.findByRole("heading", { level: 1, name });

/** The outermost part around an element that is on its way, which brings all in it along. */
function comingIn(element: HTMLElement): HTMLElement | undefined {
  const around: HTMLElement[] = [];
  for (let each: HTMLElement | null = element; each; each = each.parentElement) around.push(each);
  return around.findLast((each) => movesOf(each).length > 0);
}

const pageMoves = ["opacity", "translate"].map((property) => ({
  property,
  duration: 160,
  curve: "cubic-bezier(0, 0, 0, 1)",
}));

describe("A page that is opened (#412)", () => {
  it.each([
    ["Settings", "General"],
    ["Plugins", "Plugins"],
    ["Claude Code", "Claude Code"],
    ["Archived", "Archived sessions"],
  ])("fades in and rises to its place: %s", async (link, title) => {
    await openPage("/session/session-1", { reduceMotion: "off" });
    await holdMotion();

    await open(link);

    const column = comingIn(await heading(title));
    if (!column) throw new Error("the page does not move");
    expect(movesOf(column)).toEqual(pageMoves);
    const move = await moveOf(column);
    // Never an empty window between two pages.
    expect(move.at(0)).toMatchObject({ opacity: 0.2, y: 4, x: 0 });
    expect(move.at(160)).toMatchObject({ opacity: 1, y: 0, x: 0 });
  });

  it("takes a click and a key from its first frame", async () => {
    await openPage("/session/session-1", { reduceMotion: "off" });
    await holdMotion();
    await open("Plugins");
    await open("Marketplaces");

    const source = await screen.findByRole("textbox", { name: "Source" });
    await userEvent.click(source);
    await userEvent.keyboard("example/tools");

    expect(source).toHaveValue("example/tools");
    expect(screen.getByRole("button", { name: "Add" })).toBeEnabled();
    expect(comingIn(source), "it is still on its way").toBeDefined();
  });

  it("is there at once with reduced motion, and so are its tabs", async () => {
    await openPage("/session/session-1", { reduceMotion: "on" });
    await holdMotion();

    await open("Settings");
    await heading("General");

    expect(moving()).toEqual([]);
  });

  it("shows a session at once", async () => {
    await openPage("/settings/general", { reduceMotion: "off" });
    await holdMotion();

    await userEvent.click(screen.getByRole("link", { name: "Back" }));

    const main = await screen.findByRole("main");
    expect(comingIn(main)).toBeUndefined();
  });

  it("brings in only what the tab changes", async () => {
    await openPage("/plugins/installed", { reduceMotion: "off" });
    await holdMotion();

    await open("Marketplaces");

    const content = comingIn(await screen.findByRole("textbox", { name: "Source" }));
    if (!content) throw new Error("the tab does not move");
    expect(movesOf(content)).toEqual(pageMoves);
    expect(content).not.toContainElement(await heading("Plugins"));
  });

  it("shows what a search in Settings finds at once, and the tab again after it", async () => {
    await openPage("/settings/general", { reduceMotion: "off" });
    await holdMotion();
    const search = within(sidebar()).getByRole("searchbox");

    await userEvent.fill(search, "zoom");
    expect(comingIn(await screen.findByText(/^Zoom/))).toBeUndefined();
    await userEvent.clear(search);
    expect(comingIn(await heading("General"))).toBeUndefined();
  });
});

describe("The sidebar's content (#412)", () => {
  const slide = { property: "transform", duration: 240, curve: "cubic-bezier(0, 0, 0, 1)" };

  it("comes from the right going into a page, and from the left coming back", async () => {
    await openPage("/session/session-1", { reduceMotion: "off" });
    await holdMotion();

    await open("Settings");
    const tabs = comingIn(await screen.findByRole("navigation", { name: "Settings sections" }));
    if (!tabs) throw new Error("the tabs do not move");
    expect(movesOf(tabs)).toContainEqual(slide);
    expect(tabs.getBoundingClientRect().left).toBeGreaterThan(
      sidebar().getBoundingClientRect().left,
    );
    // What is still outside the sidebar is not drawn over the page.
    expect(getComputedStyle(sidebar()).overflowX).toBe("clip");

    await userEvent.click(screen.getByRole("link", { name: "Back" }));
    const sessions = comingIn(await screen.findByRole("navigation", { name: "Main navigation" }));
    if (!sessions) throw new Error("the sessions do not move");
    expect(movesOf(sessions)).toContainEqual(slide);
    expect(sessions.getBoundingClientRect().left).toBeLessThan(
      sidebar().getBoundingClientRect().left,
    );
  });

  it("stays still from tab to tab", async () => {
    await openPage("/plugins/installed", { reduceMotion: "off" });
    await holdMotion();

    await open("Marketplaces");
    await screen.findByRole("textbox", { name: "Source" });

    expect(comingIn(screen.getByRole("navigation", { name: "Plugins tabs" }))).toBeUndefined();
  });
});
