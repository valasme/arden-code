import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import type { Session } from "@/ipc/bindings";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

/** The time the tests run at: the clock is held there, so "5 min. ago" is exact (F-412). */
const testTime = new Date("2026-09-30T14:05:00Z");
const minutesAgo = (minutes: number) =>
  new Date(testTime.getTime() - minutes * 60_000).toISOString();

/** A Claude session on Opus, last used five minutes ago, with one finished turn. */
function usedSession(id: string, title: string): Session {
  return {
    ...sessionNamed(id, title, "playground", "claude"),
    model: "opus",
    updatedAt: minutesAgo(5),
    turns: [
      {
        id: `${id}-turn`,
        prompt: title,
        origin: { kind: "message" },
        startedAt: minutesAgo(5),
        status: "done",
        canRewind: false,
        items: [],
      },
    ],
  };
}

function renderApp(entry = "/") {
  const history = createMemoryHistory({ initialEntries: [entry] });
  render(<App history={history} />);
  return history;
}

const sidebar = () => screen.getByRole("complementary", { name: "Sidebar" });
const findSidebar = () => screen.findByRole("complementary", { name: "Sidebar" });

beforeEach(async () => {
  // Only the date is held: timers run, so the app works as it does.
  vi.useFakeTimers({ toFake: ["Date"], now: testTime });
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
});

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("Row detail (#239)", () => {
  it("shows only a session's title by default", async () => {
    startSessionsRust({ sessions: [usedSession("s1", "Fix the build")] });
    renderApp();

    const row = await within(await findSidebar()).findByRole("link", { name: "Fix the build" });

    expect(row.textContent).toBe("Fix the build");
    expect(row).not.toHaveAccessibleDescription();
  });

  it("marks a session that replies or waits for an answer at Title only too", async () => {
    const user = userEvent.setup();
    const rust = startSessionsRust({
      sessions: [usedSession("s2", "Write the docs"), usedSession("s1", "Fix the build")],
    });
    const history = renderApp("/session/s1");
    await user.type(await screen.findByRole("textbox", { name: "Message" }), "Go on{Enter}");
    history.push("/session/s2");
    await screen.findByRole("heading", { level: 1, name: "Write the docs" });
    const row = () => within(sidebar()).getByRole("link", { name: "Fix the build" });

    await waitFor(() => {
      expect(row()).toHaveAccessibleDescription("Replying");
    });
    expect(row().querySelector('[data-reply-mark="replying"]')).toBeVisible();

    rust.emit({
      type: "itemAdded",
      turnId: "turn-2",
      item: {
        type: "approval",
        id: "s1-approval",
        toolCallId: null,
        action: "runCommand",
        subject: "npm test",
        detail: "Run the tests",
        rule: null,
        state: "waiting",
      },
    });
    await waitFor(() => {
      expect(row()).toHaveAccessibleDescription("Waiting for your answer");
    });
    expect(row().querySelector('[data-reply-mark="waiting"]')).toBeVisible();
    await expectNoAccessibilityViolations(sidebar());

    rust.emit({ type: "finished", turnId: "turn-2" });
    await waitFor(() => {
      expect(row()).not.toHaveAccessibleDescription();
    });
    expect(row().querySelector("[data-reply-mark]")).toBeNull();
  });

  it("at Status, names a row by its title and describes its agent and its reply", async () => {
    const user = userEvent.setup();
    const rust = startSessionsRust({
      rowDetail: "status",
      sessions: [usedSession("s2", "Write the docs"), usedSession("s1", "Fix the build")],
    });
    const history = renderApp("/session/s1");
    const row = await within(await findSidebar()).findByRole("link", { name: "Fix the build" });
    expect(row).toHaveAccessibleDescription("Claude");

    await user.type(await screen.findByRole("textbox", { name: "Message" }), "Go on{Enter}");
    await waitFor(() => {
      expect(row).toHaveAccessibleDescription("Claude · Replying");
    });

    // The row says so from another session too.
    history.push("/session/s2");
    await screen.findByRole("heading", { level: 1, name: "Write the docs" });
    rust.emit({
      type: "itemAdded",
      turnId: "turn-2",
      item: {
        type: "approval",
        id: "s1-approval",
        toolCallId: null,
        action: "runCommand",
        subject: "npm test",
        detail: "Run the tests",
        rule: null,
        state: "waiting",
      },
    });
    await waitFor(() => {
      expect(
        within(sidebar()).getByRole("link", { name: "Fix the build" }),
      ).toHaveAccessibleDescription("Claude · Waiting for your answer");
    });

    rust.emit({ type: "finished", turnId: "turn-2" });
    await waitFor(() => {
      expect(
        within(sidebar()).getByRole("link", { name: "Fix the build" }),
      ).toHaveAccessibleDescription("Claude");
    });
  });

  it("at Details, shows the model, when it was last used and the turns under the title", async () => {
    startSessionsRust({
      rowDetail: "details",
      sessions: [usedSession("s1", "Fix the build"), sessionNamed("s2", "Try it")],
    });
    renderApp();

    const row = await within(await findSidebar()).findByRole("link", { name: "Fix the build" });
    expect(row.querySelector("[data-facts]")?.textContent).toBe("Opus · 5 min. ago · 1 turn");
    expect(row).toHaveAccessibleDescription("Claude · Opus · 5 min. ago · 1 turn");
    // No model is chosen and no message was sent: only when it was made is left.
    const fresh = within(sidebar()).getByRole("link", { name: "Try it" });
    expect(fresh).toHaveAccessibleDescription(/^Demo agent · [^·]+$/);
    await expectNoAccessibilityViolations(sidebar());
  });

  it("at Details, drops whole facts from the end of the line when the sidebar is narrow", async () => {
    await page.viewport(500, 560);
    startSessionsRust({
      rowDetail: "details",
      sessions: [{ ...usedSession("s1", "Fix the build"), model: "claude-opus-4-5-20251101" }],
    });
    renderApp();
    const row = await within(await findSidebar()).findByRole("link", { name: "Fix the build" });
    const line = row.querySelector("[data-facts]");
    if (!(line instanceof HTMLElement)) throw new Error("no line of facts");

    const bottom = line.getBoundingClientRect().bottom;
    const shown = [...line.children].filter((fact) => fact.getBoundingClientRect().top < bottom);
    expect(shown.map((fact) => fact.textContent)).toEqual(["claude-opus-4-5-20251101"]);
    expect(row).toHaveAccessibleDescription(
      "Claude · claude-opus-4-5-20251101 · 5 min. ago · 1 turn",
    );
  });

  it("at Details, follows the model the person picks", async () => {
    const user = userEvent.setup();
    startSessionsRust({ rowDetail: "details", sessions: [usedSession("s1", "Fix the build")] });
    renderApp("/session/s1");
    const row = await within(await findSidebar()).findByRole("link", { name: "Fix the build" });
    expect(row).toHaveAccessibleDescription(/· Opus ·/);

    await user.click(await screen.findByRole("button", { name: "Model: Opus" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Sonnet" }));

    await waitFor(() => {
      expect(row).toHaveAccessibleDescription(/· Sonnet ·/);
    });
  });

  it("switches to the next level from the command palette", async () => {
    const user = userEvent.setup();
    const rust = startSessionsRust({ rowDetail: "details" });
    renderApp();
    await within(await findSidebar()).findByRole("button", { name: /^New session(?! in)/ });

    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByRole("combobox"), "Next row detail{Enter}");

    await waitFor(() => {
      expect(rust.callsTo("change_setting")).toEqual([
        { change: { appearanceRowDetail: "title" } },
      ]);
    });
  });
});
