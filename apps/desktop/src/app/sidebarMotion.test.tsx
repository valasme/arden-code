import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { ReduceMotion, Session } from "@/ipc/bindings";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { useSessionDialogsStore } from "@/state/sessionDialogs";
import { closing } from "@/lib/motion";
import { animationsDone, catchDisclosureMoves, catchFadeOut, motionDone } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { motionByTheFrame } from "@/test/motionByTheFrame";
import { boxOf, mark, markUntilOn } from "@/test/slidingMark";
import { folderProject, sessionNamed, startSessionsRust } from "@/test/sessions";
import { sizeWindow } from "@/test/windowSize";

import { App } from "./App";

import "@/styles/global.css";

const sidebar = () => screen.getByRole("complementary", { name: "Sidebar" });

/** A menu item, once its menu has faded in. */
async function shownItem(name: RegExp) {
  const item = await screen.findByRole("menuitem", { name });
  await waitFor(() => {
    expect(item).toBeVisible();
  });
  return item;
}

/** The sidebar row of a session, wherever it is listed, and whether it is still on its way. */
const sessionRow = (id: string) =>
  sidebar().querySelector<HTMLElement>(`li[data-session-id="${id}"]`);

/** Where a row is moved to from its place in the list, in pixels down. */
const offset = (row: HTMLElement) => new DOMMatrix(getComputedStyle(row).transform).m42;

/** A row at rest under Pinned. */
const restingInPinned = (row: HTMLElement | null) =>
  row !== null &&
  offset(row) === 0 &&
  within(sidebar()).queryByRole("region", { name: "Pinned" })?.contains(row) === true;

/**
 * Where a row is drawn on each frame until it has `arrived`, moved from its place in the list. A
 * session's action lands some frames after its menu item is clicked, later when the machine is
 * busy, so the frames run until then, for 5s at most. Move Motion by the frame first
 * (`motionByTheFrame`), or a busy machine can draw none of the move.
 */
async function framesOf(id: string, arrived: (row: HTMLElement | null) => boolean) {
  const frames: { y: number }[] = [];
  const end = performance.now() + 5000;
  while (performance.now() < end) {
    // oxlint-disable-next-line no-await-in-loop -- one look at the row on each frame
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const row = sessionRow(id);
    if (row) frames.push({ y: offset(row) });
    if (arrived(row)) break;
  }
  return frames;
}

/**
 * Runs an action that takes a session's row away, and checks the row fades out rather than going at
 * once, with its section or alone: out of reach and unread from the start of its fade, and gone at
 * the end. The fade is caught as it starts, since a busy machine can draw no frame during it.
 */
async function expectFadesOut(id: string, act: () => Promise<void>) {
  const fades = catchFadeOut(() => sessionRow(id));
  await act();
  const fade = await fades.first();
  expect(fade.opacity, "it fades").toEqual([1, 0]);
  expect(fade.duration, "as everything leaving does").toBe(closing.duration * 1000);
  expect({ inert: fade.inert, hidden: fade.hidden }, "out of reach and unread").toEqual({
    inert: true,
    hidden: true,
  });
  await waitFor(() => {
    expect(sessionRow(id), "gone at the end").toBeNull();
  });
}

async function showSidebar(sessions: Session[], reduceMotion: ReduceMotion = "off") {
  startSessionsRust({ folders: [folderProject("folder-1", "my-app")], sessions, reduceMotion });
  const user = userEvent.setup();
  render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
  await within(await screen.findByRole("complementary", { name: "Sidebar" })).findByRole("link", {
    name: sessions.at(-1)?.title ?? "",
  });
  return user;
}

const twoSessions = (reduceMotion: ReduceMotion = "off") =>
  showSidebar(
    [sessionNamed("session-1", "Fix the build"), sessionNamed("session-2", "Write the docs")],
    reduceMotion,
  );

/** Runs one of a session's actions from its row's … button. */
async function actOn(user: ReturnType<typeof userEvent.setup>, title: string, action: RegExp) {
  await user.click(within(sidebar()).getByRole("button", { name: `Actions for ${title}` }));
  await user.click(await shownItem(action));
}

beforeEach(async () => {
  await sizeWindow(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
  useSessionDialogsStore.setState(useSessionDialogsStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
  document.documentElement.removeAttribute("data-motion");
});

describe("A sidebar row", () => {
  it("moves up to Pinned from where it was when its session is pinned", async () => {
    const user = await twoSessions();
    motionByTheFrame();
    await actOn(user, "Fix the build", /^Pin/);

    const frames = await framesOf("session-1", restingInPinned);

    expect(
      frames.some(({ y }) => y > 1),
      "it starts below, where it was",
    ).toBe(true);
    expect(frames.at(-1)?.y).toBe(0);
    await motionDone(sidebar());
    await expectNoAccessibilityViolations(document.body);
  });

  it("fades out of the sidebar, out of reach at once, when its session is archived", async () => {
    const user = await twoSessions();

    await expectFadesOut("session-1", async () => {
      await user.click(await screen.findByRole("button", { name: "Session actions" }));
      await user.click(await shownItem(/^Archive/));
    });
  });

  it("fades out of the Playground, which stays with a button for a new session", async () => {
    const user = await showSidebar([sessionNamed("session-1", "Fix the build")]);

    await expectFadesOut("session-1", () => actOn(user, "Fix the build", /^Archive/));
    expect(
      within(sidebar()).getByRole("button", { name: "New session in the Playground" }),
    ).toBeVisible();
  });

  it("fades out with its project's name when it was the project's last session", async () => {
    const user = await showSidebar([
      sessionNamed("session-1", "Fix the build"),
      sessionNamed("session-2", "In the folder", "folder-1"),
    ]);

    await expectFadesOut("session-2", () => actOn(user, "In the folder", /^Archive/));
    expect(within(sidebar()).queryByRole("heading", { name: "my-app" })).toBeNull();
  });

  it("fades out with Pinned's name when it was the last pinned session", async () => {
    const user = await twoSessions();
    await actOn(user, "Write the docs", /^Pin/);
    await within(sidebar()).findByRole("heading", { name: "Pinned" });
    await motionDone(sidebar());

    await expectFadesOut("session-2", () => actOn(user, "Write the docs", /^Archive/));
    expect(within(sidebar()).queryByRole("heading", { name: "Pinned" })).toBeNull();
  });

  it("fades out with its project when the project is removed", async () => {
    const user = await showSidebar([
      sessionNamed("session-1", "Fix the build"),
      sessionNamed("session-2", "In the folder", "folder-1"),
    ]);
    await user.click(within(sidebar()).getByRole("button", { name: "Actions for my-app" }));
    await user.click(await shownItem(/^Remove project/));
    const question = await screen.findByRole("alertdialog", { name: "Remove “my-app”?" });
    await animationsDone(question);

    await expectFadesOut("session-2", () =>
      user.click(within(question).getByRole("button", { name: "Remove project" })),
    );
  });

  it("moves to its place at once, and leaves at once, with reduced motion", async () => {
    const user = await twoSessions("on");
    await actOn(user, "Fix the build", /^Pin/);

    const pinning = await framesOf("session-1", restingInPinned);
    expect(pinning.every(({ y }) => y === 0)).toBe(true);
    expect(
      within(sidebar()).getByRole("heading", { name: "Pinned" }),
      "pinned by now",
    ).toBeVisible();

    const fades = catchFadeOut(() => sessionRow("session-1"));
    await user.click(await screen.findByRole("button", { name: "Session actions" }));
    await user.click(await shownItem(/^Archive/));

    await waitFor(() => {
      expect(sessionRow("session-1"), "archived").toBeNull();
    });
    expect(
      fades.caught().filter(({ duration }) => duration > 0),
      "it leaves without a fade",
    ).toEqual([]);
  });
});

/**
 * The animations on the page on each frame for 200ms that last 1ms or more, a spinner aside. With
 * reduced motion, CSS still runs each change as a 0.01ms transition (motion.css), over by the next
 * frame or so.
 */
async function lastingAnimations() {
  const lasting = new Set<string>();
  const end = performance.now() + 200;
  while (performance.now() < end) {
    // oxlint-disable-next-line no-await-in-loop -- one look at the page on each frame
    await new Promise((resolve) => requestAnimationFrame(resolve));
    for (const animation of document.getAnimations()) {
      const name = animation instanceof CSSAnimation ? animation.animationName : animation.id;
      const ms = Number(animation.effect?.getComputedTiming().duration);
      if (name !== "spin" && ms >= 1) lasting.add(`${name || "unnamed"} ${ms}ms`);
    }
  }
  return [...lasting];
}

describe("With reduced motion", () => {
  it("nothing but a spinner moves as an overlay opens, a row moves and a disclosure opens", async () => {
    const user = await showSidebar(
      [
        {
          ...sessionNamed("session-1", "Fix the build"),
          turns: [
            {
              id: "turn-1",
              prompt: "Fix the build",
              origin: { kind: "message" },
              startedAt: "2026-10-03T09:00:00Z",
              status: "done",
              canRewind: false,
              items: [{ type: "thinking", id: "turn-1-thinking", text: "First I will read it." }],
            },
          ],
        },
        sessionNamed("session-2", "Write the docs"),
      ],
      "on",
    );

    await user.click(within(sidebar()).getByRole("button", { name: "Actions for Write the docs" }));
    expect(await lastingAnimations(), "an overlay").toEqual([]);

    await user.click(await shownItem(/^Pin/));
    expect(await lastingAnimations(), "a row").toEqual([]);

    // A disclosure's move is not among the page's animations, so it is caught as it starts.
    const moves = await catchDisclosureMoves();
    await user.click(await screen.findByText("Thinking"));
    const opening = await moves.next();
    expect(opening.duration, "a disclosure").toBeLessThan(1);
  });
});

describe("The open tab's mark", () => {
  it("slides to the tab opened next", async () => {
    const user = userEvent.setup();
    startSessionsRust({ reduceMotion: "off" });
    render(<App history={createMemoryHistory({ initialEntries: ["/settings/appearance"] })} />);
    const tab = async (name: string) => within(sidebar()).findByRole("link", { name });
    const appearance = await screen.findByRole("link", { name: "Appearance" });
    expect(mark(sidebar()), "it rests at first").toEqual(boxOf(appearance));
    const keyboard = await tab("Keyboard");

    motionByTheFrame();
    await user.click(keyboard);
    const drawn = await markUntilOn(() => keyboard, sidebar());

    const from = boxOf(appearance).top;
    const between = drawn.filter(({ top }) => top > from + 1 && top < boxOf(keyboard).top - 1);
    expect(between, "it is on its way").not.toEqual([]);
    await expectNoAccessibilityViolations(document.body);
  });
});
