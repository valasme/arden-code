import { mockIPC } from "@tauri-apps/api/mocks";
import { render, screen, waitFor } from "@testing-library/react";

import { Toaster } from "@/components/Toaster";
import type { AppError } from "@/ipc/bindings";
import { settled } from "@/test/settled";

import { WebEngineNotice } from "./WebEngineNotice";

import "@/styles/global.css";

/** Starts the app with the notice Rust holds, and returns the commands the page called. */
function startApp(notice: AppError | null) {
  Object.assign(globalThis, { isTauri: true });
  const calls: string[] = [];
  mockIPC(
    (command) => {
      calls.push(command);
      return command === "take_web_engine_notice" ? notice : null;
    },
    { shouldMockEvents: true },
  );
  return calls;
}

function renderNotice() {
  return render(
    <>
      <WebEngineNotice />
      <Toaster />
    </>,
  );
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("The web engine notice", () => {
  it("tells the person the window was started again, with the error code", async () => {
    startApp({
      code: "ARD-WIN-002",
      messageKey: "errors.ARD-WIN-002",
      details: "renderer exited",
    });
    renderNotice();

    await screen.findByText("Notice (ARD-WIN-002)");
    await waitFor(() => {
      expect(screen.getByText("Notice (ARD-WIN-002)")).toBeVisible();
    });
    expect(screen.getByText(/The part of Arden Code that draws the window stopped/)).toBeVisible();
  });

  it("says nothing when nothing happened", async () => {
    const calls = startApp(null);
    renderNotice();

    await waitFor(() => {
      expect(calls).toContain("take_web_engine_notice");
    });
    await settled();
    expect(screen.queryByText(/Notice/)).toBeNull();
  });
});
