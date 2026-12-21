import { createBrowserHistory, type RouterHistory } from "@tanstack/react-router";
import { mockIPC } from "@tauri-apps/api/mocks";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";

import { App } from "./App";

import "@/styles/global.css";

const back = () => screen.getByRole("button", { name: "Back" });
const forward = () => screen.getByRole("button", { name: "Forward" });
const heading = (name: string) => screen.findByRole("heading", { level: 1, name });

// The browser's own history, as the app has it, not the memory one the other tests use: it counts
// no further than 50 entries.
describe("Back and Forward over many pages (#399)", () => {
  const testPage = window.location.href;
  let history: RouterHistory;

  /** Opens the app on the entry the browser is at, as a start or a reload does. */
  function open() {
    history = createBrowserHistory();
    render(<App history={history} />);
  }

  function close() {
    cleanup();
    history.destroy();
  }

  beforeEach(async () => {
    await page.viewport(1280, 800);
    mockIPC((command) => {
      if (command === "app_info") return { name: "Arden Code", version: "0.1.0" };
      throw new Error(`unexpected command: ${command}`);
    });
    window.history.pushState(null, "", "/");
    open();
  });

  afterEach(() => {
    close();
    window.history.replaceState(null, "", testPage);
  });

  /** Visits so many pages, ending on General, with Appearance before it. */
  async function visit(count: number) {
    for (let left = count; left > 0; left -= 1) {
      history.push(left % 2 === 1 ? "/settings/general" : "/settings/appearance");
      // Written to the browser's history now, not once for all of them.
      history.flush();
    }
    await heading("General");
  }

  it("goes forward again after 60 pages and one Back", async () => {
    const user = userEvent.setup();
    await visit(60);
    expect(forward()).toBeDisabled();

    await user.click(back());
    await heading("Appearance");
    expect(forward()).toBeEnabled();
    await user.click(forward());
    await heading("General");
    expect(forward()).toBeDisabled();

    await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
    await heading("Appearance");
    await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
    await heading("General");
  });

  it("goes nowhere forward once another page is opened after Back", async () => {
    const user = userEvent.setup();
    await visit(60);
    await user.click(back());
    await heading("Appearance");
    expect(forward()).toBeEnabled();

    history.push("/settings/keyboard");
    await heading("Keyboard");

    expect(forward()).toBeDisabled();
    expect(back()).toBeEnabled();
  });

  it("knows both after a reload", async () => {
    const user = userEvent.setup();
    await visit(60);
    await user.click(back());
    await heading("Appearance");

    close();
    open();
    await heading("Appearance");
    expect(back()).toBeEnabled();
    expect(forward()).toBeEnabled();
    await user.click(forward());
    await heading("General");

    close();
    open();
    await heading("General");
    await waitFor(() => {
      expect(forward()).toBeDisabled();
    });
    expect(back()).toBeEnabled();
  });
});
