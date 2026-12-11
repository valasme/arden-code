import { createMemoryHistory } from "@tanstack/react-router";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";

import { noSessions } from "@/ipc/queries";
import { settingsWith } from "@/test/settings";

import { App } from "./App";
import { AppErrorBoundary } from "./AppErrorBoundary";

import "@/styles/global.css";

function mockRust() {
  mockIPC((command) => {
    if (command === "app_info") return { name: "Arden Code", version: "0.1.0" };
    return null;
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  // Toasts live in a global store, so one test's notice would otherwise show up in the next.
  toast.dismiss();
});

function Bomb(): never {
  throw new Error("the whole shell failed");
}

describe("a page that fails", () => {
  it("shows the error screen with its code, and keeps the title bar and sidebar", async () => {
    mockRust();
    vi.spyOn(console, "error").mockImplementation(() => {});

    render(<App history={createMemoryHistory({ initialEntries: ["/dev/errors?fail=render"] })} />);

    expect(await screen.findByRole("heading", { name: "Something went wrong" })).toBeVisible();
    expect(screen.getByText("ARD-APP-002")).toBeVisible();
    expect(screen.getByRole("banner")).toBeVisible();
    expect(screen.getByRole("complementary", { name: "Sidebar" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Copy details" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Reload" })).toBeVisible();
    // Outside the app there is no logs folder to open.
    expect(screen.queryByRole("button", { name: "Open logs" })).toBeNull();
  });
});

describe("a failure above the pages", () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, "isTauri");
  });

  it("shows the error screen instead of a blank window, even with no app around it", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    render(
      <AppErrorBoundary>
        <Bomb />
      </AppErrorBoundary>,
    );

    expect(screen.getByRole("heading", { name: "Something went wrong" })).toBeVisible();
    expect(screen.getByText("ARD-APP-002")).toBeVisible();
  });

  it("shows the error screen when a service beside the pages fails in the app", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    Object.assign(globalThis, { isTauri: true });
    mockWindows("main");
    mockIPC(
      (command) => {
        if (command === "app_info") return { name: "Arden Code", version: "0.1.0" };
        if (command === "list_sessions") return noSessions;
        // Settings with nothing in them: what keeps the appearance on the page cannot read them.
        if (command === "get_settings") return {};
        return null;
      },
      { shouldMockEvents: true },
    );

    render(
      <App
        history={createMemoryHistory({ initialEntries: ["/"] })}
        initialSettings={settingsWith()}
      />,
    );

    // The page may fail first and show its own error screen, which the app's then replaces.
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Something went wrong" })).toBeVisible();
    });
  });
});

/** The real app in a pretend Tauri window, where one command fails as Rust would fail it. */
function startFailing(failing: string, error: unknown) {
  Object.assign(globalThis, { isTauri: true });
  mockWindows("main");
  mockIPC(
    (command) => {
      if (command === "app_info") return { name: "Arden Code", version: "0.1.0" };
      if (command === "get_settings") return settingsWith();
      if (command === "list_sessions") return noSessions;
      if (command === "plugin:window|is_fullscreen") return false;
      if (command === failing) throw error;
      return null;
    },
    { shouldMockEvents: true },
  );
}

describe("a window action that Windows refuses", () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, "isTauri");
  });

  it("says so with its code when the window menu cannot be opened", async () => {
    startFailing(
      "show_system_menu",
      JSON.stringify({ code: "ARD-WIN-001", messageKey: "errors.ARD-WIN-001", details: null }),
    );
    const user = userEvent.setup();
    render(<App history={createMemoryHistory({ initialEntries: ["/"] })} />);

    await user.click(await screen.findByRole("button", { name: "Window menu" }));

    const notice = await screen.findByText("Something went wrong (ARD-WIN-001)");
    await waitFor(() => {
      expect(notice).toBeVisible();
    });
  });

  it("says so when the window cannot go full screen", async () => {
    startFailing("plugin:window|set_fullscreen", "the window refused");
    const user = userEvent.setup();
    render(<App history={createMemoryHistory({ initialEntries: ["/"] })} />);
    await screen.findByRole("main");

    await user.keyboard("{F11}");

    // A failure that is not one of Rust's errors is the interface's own: ARD-APP-002. Another test's
    // notice with the same code may still be on its way out.
    const [notice] = await screen.findAllByText("Something went wrong (ARD-APP-002)");
    await waitFor(() => {
      expect(notice).toBeVisible();
    });
  });
});

describe("errors nobody handled", () => {
  it("appear as a notice with the error code and a way to copy the details", async () => {
    mockRust();
    render(<App history={createMemoryHistory({ initialEntries: ["/"] })} />);
    await screen.findByRole("main");

    window.dispatchEvent(
      new ErrorEvent("error", {
        error: new TypeError("x is undefined"),
        message: "x is undefined",
      }),
    );

    const notice = await screen.findByText("Something went wrong (ARD-APP-002)");
    await waitFor(() => {
      expect(notice).toBeVisible();
    });
    expect(screen.getByText("The interface hit an error it could not handle.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Copy details" })).toBeVisible();
  });

  it("include a promise rejected with nothing to handle it, with Rust's code when it has one", async () => {
    mockRust();
    render(<App history={createMemoryHistory({ initialEntries: ["/"] })} />);
    await screen.findByRole("main");
    const reason = JSON.stringify({
      code: "ARD-SET-001",
      messageKey: "errors.ARD-SET-001",
      details: "disk full",
    });
    const promise = Promise.reject(new Error(reason));
    promise.catch(() => {});

    window.dispatchEvent(new PromiseRejectionEvent("unhandledrejection", { promise, reason }));

    expect(await screen.findByText("Something went wrong (ARD-SET-001)")).toBeInTheDocument();
  });
});
