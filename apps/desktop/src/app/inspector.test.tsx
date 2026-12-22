import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { openPage } from "@/test/everyPage";

import "@/styles/global.css";

const inspector = () => screen.queryByRole("complementary", { name: "Inspector" });
const sidebar = () => screen.queryByRole("complementary", { name: "Sidebar" });
const toggle = () => screen.getByRole("button", { name: "Inspector" });
const widthOf = (region: HTMLElement | null) =>
  Math.round(region?.getBoundingClientRect().width ?? 0);

/** Makes the window another size, and waits until the app has taken it. */
async function resizeTo(width: number, height: number) {
  await page.viewport(width, height);
  await waitFor(() => {
    expect(useLayoutStore.getState().room).toBe(width - 2);
  });
}

async function openSettings(user: ReturnType<typeof userEvent.setup>) {
  await user.keyboard("{Control>},{/Control}");
  await screen.findByRole("heading", { level: 1, name: "General" });
}

async function backToSession(user: ReturnType<typeof userEvent.setup>) {
  await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
  await screen.findByRole("main", { name: "Session" });
}

beforeEach(() => {
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
});

describe("the inspector shows only with an open session (#408)", () => {
  it.each(["/", "/settings/general", "/plugins/installed", "/claude/memory", "/archived", "/logs"])(
    "is away on %s, and its toggle says why",
    async (route) => {
      const user = userEvent.setup();
      useLayoutStore.getState().show("inspector", true);
      await openPage(route);

      expect(inspector()).toBeNull();
      expect(toggle()).toHaveAttribute("aria-disabled", "true");
      expect(toggle()).toHaveAttribute("aria-pressed", "false");
      expect(toggle()).toHaveAccessibleDescription("Open a session to show it.");
      await user.hover(toggle());
      expect(await screen.findByRole("tooltip")).toHaveTextContent("Open a session to show it.");
      expect(getComputedStyle(toggle()).backgroundColor).toBe("rgba(0, 0, 0, 0)");

      await user.click(toggle());
      await user.keyboard("{Control>}j{/Control}");
      expect(inspector()).toBeNull();
    },
  );

  it("comes back as it was left when a session opens again", async () => {
    const user = userEvent.setup();
    await openPage("/session/session-1");
    expect(toggle()).not.toHaveAttribute("aria-disabled", "true");
    expect(toggle()).not.toHaveAccessibleDescription();
    await user.click(toggle());
    await waitFor(() => {
      expect(widthOf(inspector())).toBe(320);
    });

    await openSettings(user);
    expect(inspector()).toBeNull();
    // The page has the room the inspector gave up.
    const main = screen.getByRole("main");
    expect(Math.round(main.getBoundingClientRect().right)).toBeGreaterThanOrEqual(1278);

    await backToSession(user);
    expect(widthOf(inspector())).toBe(320);
    await user.click(toggle());
    expect(inspector()).toBeNull();

    await openSettings(user);
    await backToSession(user);
    expect(inspector()).toBeNull();
  });

  it("describes a toggle that works by its command and its shortcut", async () => {
    const user = userEvent.setup();
    await openPage("/session/session-1");

    await user.hover(toggle());
    await waitFor(() => {
      expect(toggle()).toHaveAccessibleDescription("Toggle inspector Ctrl+J");
    });
  });

  it("leaves its commands out of the command palette", async () => {
    const user = userEvent.setup();
    await openPage("/settings/general");

    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });

    expect(within(palette).getByRole("option", { name: /Toggle sidebar/ })).toBeInTheDocument();
    expect(within(palette).queryByRole("option", { name: /Toggle inspector/ })).toBeNull();
    expect(within(palette).queryByRole("option", { name: /Show changes/ })).toBeNull();
  });

  it("gives the sidebar, with a page's tabs, the room it took from it", async () => {
    const user = userEvent.setup();
    await openPage("/session/session-1");
    await resizeTo(700, 700);
    await user.click(toggle());
    await waitFor(() => {
      expect(sidebar()).toBeNull();
    });

    await openSettings(user);
    expect(widthOf(sidebar())).toBe(260);

    await backToSession(user);
    expect(sidebar()).toBeNull();
    expect(widthOf(inspector())).toBe(320);
  });

  it("leaves a page alone in the smallest window, and covers the session again after", async () => {
    const user = userEvent.setup();
    await openPage("/session/session-1");
    await resizeTo(500, 560);
    await user.click(toggle());
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();

    await openSettings(user);
    expect(inspector()).toBeNull();
    expect(screen.getByRole("main")).toBeVisible();
    // The focus was in the inspector, which went away.
    expect(document.activeElement).not.toBe(document.body);

    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    const close = await screen.findByRole("button", { name: "Close the inspector" });
    expect(inspector()?.contains(document.activeElement)).toBe(true);
    await user.click(close);
    expect(screen.getByRole("textbox", { name: "Message" })).toBeVisible();
  });

  it("can not be dragged open where it does not show", async () => {
    const user = userEvent.setup();
    await openPage("/settings/general");
    const handle = screen.getByRole("separator", { name: "Resize the inspector" });
    const { x, y, height } = handle.getBoundingClientRect();
    const at = (by: number) => ({ clientX: x + by, clientY: y + height / 2 });

    await user.pointer([
      { keys: "[MouseLeft>]", target: handle, coords: at(0) },
      { target: handle, coords: at(-200) },
      { target: handle, coords: at(-400) },
      { keys: "[/MouseLeft]", target: handle, coords: at(-400) },
    ]);

    expect(inspector()).toBeNull();
    expect(useLayoutStore.getState().wanted.inspector).toBe(false);
  });
});
