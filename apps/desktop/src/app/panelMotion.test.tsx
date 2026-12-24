import { createMemoryHistory } from "@tanstack/react-router";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { onTestFinished } from "vitest";
import { page } from "vitest/browser";

import type { ReduceMotion } from "@/ipc/bindings";
import { defaultSettings } from "@/ipc/defaults.gen";
import { useLayoutStore } from "@/state/layout";
import { animationsDone, frameDrawn, holdMotion, movesOf } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
});

const area = (name: string) => {
  const found = document.querySelector<HTMLElement>(`[data-area="${name}"]`);
  if (!found) throw new Error(`no ${name}`);
  return found;
};
/** Where a part of the window is drawn, from its left to its right. */
const drawn = (name: string) => {
  const { left, right } = area(name).getBoundingClientRect();
  return { left: Math.round(left), right: Math.round(right), middle: Math.round(left + right) / 2 };
};
const toggle = (name: string) => screen.getByRole("button", { name });
const region = (name: string) => screen.queryByRole("complementary", { name });

/** Every slide on its way across the window, of a panel, its handle or the session view. */
const slides = () =>
  [...document.querySelectorAll("[data-panel] *, [data-slot=resizable-handle]")]
    .flatMap((each) => each.getAnimations())
    .filter((each) => each instanceof CSSTransition && each.transitionProperty === "translate");

/** Draws each slide so many milliseconds in, or ends it. */
async function slidesAt(ms: number | "end") {
  for (const each of slides()) {
    if (ms === "end") each.finish();
    else each.currentTime = ms;
  }
  await act(frameDrawn);
}

/** The app with a session open, its panels measured and the motion setting applied. */
async function openSession({ reduceMotion = "off" }: { reduceMotion?: ReduceMotion } = {}) {
  startSessionsRust({ sessions: [sessionNamed("session-1", "Fix the build")], reduceMotion });
  render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
  await screen.findByRole("textbox", { name: "Message" });
  await waitFor(() => {
    expect(useLayoutStore.getState().room).toBeLessThanOrEqual(window.innerWidth);
    expect(document.documentElement.dataset["motion"]).toBe(
      reduceMotion === "on" ? "reduce" : "full",
    );
  });
  return userEvent.setup();
}

/** Opens or closes a side panel, and waits until it is there or gone. */
async function toggled(user: UserEvent, name: string) {
  await user.click(toggle(name));
  await waitFor(() => {
    expect(slides()).toEqual([]);
  });
  await act(frameDrawn);
}

const travel = { property: "translate", duration: 240, curve: "cubic-bezier(0, 0, 0, 1)" };

describe("A side panel (#412)", () => {
  it.each(["Sidebar", "Inspector"])("slides in from its side: the %s", async (name) => {
    const user = await openSession();
    const side = name === "Sidebar" ? "sidebar" : "inspector";
    if (name === "Sidebar") await toggled(user, name);
    const before = drawn("session");
    await holdMotion();

    await user.click(toggle(name));

    const panel = area(side).parentElement!;
    expect(movesOf(panel)).toEqual([travel]);
    const width = area(side).offsetWidth;
    expect(width).toBeGreaterThan(200);
    // It starts just out of the window, and what is in the middle of the session view stays there.
    expect(drawn(side).left).toBeCloseTo(name === "Sidebar" ? -width : window.innerWidth, -1);
    expect(drawn("session").middle).toBeCloseTo(before.middle, 0);

    await slidesAt("end");
    expect(drawn(side).left).toBeCloseTo(name === "Sidebar" ? 0 : window.innerWidth - width, -1);
    expect(region(name)).toBeVisible();
  });

  it.each([
    ["Sidebar", -1],
    ["Inspector", 1],
  ] as const)("slides out as wide as it was, out of reach at once: the %s", async (name, way) => {
    const user = await openSession();
    const side = name === "Sidebar" ? "sidebar" : "inspector";
    if (name === "Inspector") await toggled(user, name);
    const [open, session] = [drawn(side), drawn("session")];
    await holdMotion();

    await user.click(toggle(name));

    expect(region(name), "it is gone for a screen reader").toBeNull();
    expect(area(side).closest("[inert]"), "and for the keyboard").not.toBeNull();
    expect(drawn(side), "it is drawn where it was").toEqual(open);
    expect(drawn("session").middle).toBeCloseTo(session.middle, 0);
    await slidesAt(120);
    expect((drawn(side).left - open.left) * way, "then out of its side").toBeGreaterThan(50);

    await slidesAt("end");
    await waitFor(() => {
      expect(area(side)).not.toBeVisible();
    });
    expect(area(side).closest("[inert]")).toBeNull();
    expect(drawn("session")).toMatchObject(
      name === "Sidebar" ? { left: 1 } : { right: window.innerWidth - 1 },
    );
  });

  it("turns around where it is when it is toggled again halfway", async () => {
    const user = await openSession();
    const rest = [drawn("sidebar"), drawn("session")];
    await holdMotion();
    await user.click(toggle("Sidebar"));
    await slidesAt(40);
    const halfway = [drawn("sidebar"), drawn("session").middle];
    expect(halfway[0]).not.toEqual(rest[0]);

    await user.click(toggle("Sidebar"));

    expect(region("Sidebar"), "it can be used again").toBeVisible();
    expect([drawn("sidebar"), drawn("session").middle]).toEqual([
      halfway[0],
      expect.closeTo(Number(halfway[1]), 0),
    ]);
    await slidesAt("end");
    expect([drawn("sidebar"), drawn("session")]).toEqual(rest);
  });

  it("changes the session view's width once, in one step", async () => {
    const user = await openSession();
    const widths: number[] = [];
    const observer = new ResizeObserver(() => widths.push(area("session").offsetWidth));
    observer.observe(area("session"));
    onTestFinished(() => {
      observer.disconnect();
    });
    await act(frameDrawn);
    const before = widths.splice(0);

    await toggled(user, "Sidebar");

    expect(before).toHaveLength(1);
    expect(widths).toEqual([window.innerWidth - 2]);
  });

  it("brings its handle along", async () => {
    const user = await openSession();
    await holdMotion();

    await user.click(toggle("Inspector"));

    const handle = screen.getByRole("separator", { name: "Resize the inspector" });
    for (const ms of [0, 60, 200]) {
      // oxlint-disable-next-line no-await-in-loop -- one moment after another
      await slidesAt(ms);
      expect(handle.getBoundingClientRect().right).toBeCloseTo(
        area("inspector").getBoundingClientRect().left,
        0,
      );
    }
  });

  it("follows a drag of its handle, and a key on it, with no slide", async () => {
    const user = await openSession();
    const handle = screen.getByRole("separator", { name: "Resize the sidebar" });
    handle.focus();
    await holdMotion();

    await user.keyboard("{ArrowLeft>30/}");
    await waitFor(() => {
      expect(useLayoutStore.getState().sidebarOpen).toBe(false);
    });
    expect(slides()).toEqual([]);
    expect(area("sidebar")).not.toBeVisible();

    await user.keyboard("{ArrowRight>8/}");
    await waitFor(() => {
      expect(useLayoutStore.getState().sidebarOpen).toBe(true);
    });
    expect(slides()).toEqual([]);
    expect(drawn("sidebar").left).toBe(0);
  });

  it("is taken over by a drag on its way", async () => {
    const user = await openSession();
    await holdMotion();
    await user.click(toggle("Sidebar"));
    expect(slides()).not.toEqual([]);

    screen.getByRole("separator", { name: "Resize the sidebar" }).focus();
    await user.keyboard("{ArrowRight>8/}");

    await waitFor(() => {
      expect(useLayoutStore.getState().sidebarOpen).toBe(true);
    });
    expect(slides()).toEqual([]);
    expect(drawn("sidebar").left).toBe(0);
  });

  it("is there at once when the window makes room for it", async () => {
    await openSession();
    await holdMotion();

    await page.viewport(520, 800);
    await page.viewport(400, 800);
    await page.viewport(1280, 800);
    await act(frameDrawn);

    expect(slides()).toEqual([]);
    expect(region("Sidebar")).toBeVisible();
  });

  it.each([
    ["Sidebar", "closes"],
    ["Sidebar", "opens"],
    ["Inspector", "opens"],
    ["Inspector", "closes"],
  ] as const)(
    "with reduced motion the %s %s and the session view fits at once",
    async (name, action) => {
      const user = await openSession({ reduceMotion: "on" });
      const sidebar = name === "Sidebar";
      const opens = action === "opens";
      const side = sidebar ? "sidebar" : "inspector";
      // The sidebar starts open and the inspector closed.
      if (sidebar === opens) await user.click(toggle(name));
      await animationsDone(document.body);
      // Keep even a fraction of a millisecond's transition on its first frame (#429).
      await holdMotion();

      await user.click(toggle(name));

      expect(slides()).toEqual([]);
      const { sidebarWidth, inspectorWidth } = defaultSettings.layout;
      const width = opens ? (sidebar ? sidebarWidth : inspectorWidth) : 0;
      expect(area(side).checkVisibility({ visibilityProperty: true })).toBe(opens);
      const left = opens && !sidebar ? window.innerWidth - width : 0;
      expect(drawn(side)).toMatchObject({ left, right: left + width });
      expect(drawn("session")).toMatchObject(
        sidebar ? { left: width + 1 } : { right: window.innerWidth - width - 1 },
      );
    },
  );

  it("brings its content as it is, also after a page was open", async () => {
    const user = await openSession();
    await user.click(screen.getByRole("link", { name: /^Settings/ }));
    await user.click(await screen.findByRole("link", { name: "Back" }));
    const sessions = await screen.findByRole("navigation", { name: "Main navigation" });
    await animationsDone(document.body);
    await holdMotion();

    await user.click(toggle("Sidebar"));
    expect(movesOf(sessions), "as it leaves").toEqual([]);
    await slidesAt("end");
    await user.click(toggle("Sidebar"));
    expect(movesOf(sessions), "as it comes back").toEqual([]);
  });

  it("is passed over by F6 while it leaves", async () => {
    const user = await openSession();
    await holdMotion();
    await user.click(toggle("Sidebar"));
    expect(area("sidebar")).toBeVisible();

    await user.keyboard("{F6}");

    expect(document.activeElement?.closest("[data-area]")).toBe(area("session"));
  });

  it("has no accessibility violations while it leaves", async () => {
    const user = await openSession();
    await toggled(user, "Inspector");

    await user.click(toggle("Inspector"));

    await expectNoAccessibilityViolations(document.body);
  });
});

/** How far right of its place over the session view the inspector is drawn, in pixels. */
const aside = () => Math.round(drawn("inspector").left - drawn("session").left);

/** Motion starts the inspector's slide in a frame of its own. */
async function inspectorSlide() {
  const cover = area("inspector").parentElement!;
  await waitFor(() => {
    expect(movesOf(cover)).toEqual([{ ...travel, property: "transform" }]);
  });
  return cover.getAnimations()[0]!;
}

describe("The inspector over the session view, in a small window (#412)", () => {
  it("comes in from the right over the session, and goes back there", async () => {
    await page.viewport(520, 800);
    const user = await openSession();
    screen.getByRole("textbox", { name: "Message" }).focus();
    await holdMotion();

    await user.keyboard("{Control>}j{/Control}");

    expect(region("Inspector")).not.toBeNull();
    expect(
      area("session").closest("[inert]"),
      "the session is out of reach at once",
    ).not.toBeNull();
    const entering = await inspectorSlide();
    entering.currentTime = 0;
    expect(aside(), "it starts beside the window").toBeGreaterThan(200);
    expect(aside()).toBe(area("session").offsetWidth);
    expect(area("session"), "and what it comes over is still drawn").toBeVisible();
    expect(getComputedStyle(area("session")).isolation, "none of it above").toBe("isolate");

    entering.finish();
    for (const move of area("session").getAnimations()) move.finish();
    await waitFor(() => {
      expect(aside()).toBe(0);
    });
    // The focus went in with it, and nothing scrolled to it on its way.
    expect(document.activeElement?.closest("[data-area]")).toBe(area("inspector"));
    expect(drawn("session").right).toBe(519);
    await waitFor(() => {
      expect(area("session")).not.toBeVisible();
    });

    await user.click(toggle("Inspector"));
    expect(region("Inspector"), "it is gone for a screen reader").toBeNull();
    expect(area("session")).toBeVisible();
    const leaving = await inspectorSlide();
    leaving.finish();
    await waitFor(() => {
      expect(document.querySelectorAll("[data-area=inspector]")).toHaveLength(1);
    });
  });
});
