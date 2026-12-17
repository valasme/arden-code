import { createMemoryHistory } from "@tanstack/react-router";
import { mockIPC } from "@tauri-apps/api/mocks";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { expectNoAccessibilityViolations } from "@/test/axe";

import { App } from "./App";

import "@/styles/global.css";

function mockAppInfo(version = "0.1.0") {
  mockIPC((command) => {
    if (command === "app_info") {
      return { name: "Arden Code", version };
    }
    throw new Error(`unexpected command: ${command}`);
  });
}

function renderApp(entries = ["/"], initialIndex = entries.length - 1) {
  return render(<App history={createMemoryHistory({ initialEntries: entries, initialIndex })} />);
}

describe("App", () => {
  it("opens on the welcome state", async () => {
    mockAppInfo();

    renderApp();

    expect(
      await screen.findByRole("heading", { name: "What should the Demo agent work on?" }),
    ).toBeVisible();
  });

  it("shows the version Rust reports in the status bar", async () => {
    mockAppInfo("9.8.7");

    renderApp();

    expect(
      await within(await screen.findByRole("contentinfo")).findByText("Version 9.8.7"),
    ).toBeVisible();
  });

  it.each([
    "/",
    "/session/session-1",
    "/archived",
    "/settings/general",
    "/plugins/installed",
    "/claude/memory",
    "/logs",
    "/dev/design-system",
  ])("puts the title bar above the page at %s", async (route) => {
    mockAppInfo();

    renderApp([route]);

    // A page's own header counts as a banner to Testing Library too; the title bar comes first.
    const [banner] = await screen.findAllByRole("banner");
    if (!banner) throw new Error("no title bar");
    expect(banner).toHaveAttribute("data-area", "titlebar");
    const main = screen.getByRole("main");
    expect(banner).toBeVisible();
    expect(main).toBeVisible();
    expect(
      banner.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING,
      "the page comes after the title bar",
    ).toBeTruthy();
  });

  it("has no accessibility violations", async () => {
    mockAppInfo();

    const { container } = renderApp();
    await screen.findByRole("heading", { name: "What should the Demo agent work on?" });

    await expectNoAccessibilityViolations(container);
  });

  it("moves back and forward through the pages the user has visited", async () => {
    mockAppInfo();
    const user = userEvent.setup();
    renderApp(["/", "/dev/design-system"]);
    await screen.findByRole("heading", { name: "Design system" });
    const back = screen.getByRole("button", { name: "Back" });
    const forward = screen.getByRole("button", { name: "Forward" });

    expect(back).toBeEnabled();
    expect(forward).toBeDisabled();

    await user.click(back);
    expect(
      await screen.findByRole("heading", { name: "What should the Demo agent work on?" }),
    ).toBeVisible();
    expect(back).toBeDisabled();
    expect(forward).toBeEnabled();

    await user.click(forward);
    expect(await screen.findByRole("heading", { name: "Design system" })).toBeVisible();
  });
});
