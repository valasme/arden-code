import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { mockIPC } from "@tauri-apps/api/mocks";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { Entry, LogRead } from "@/ipc/bindings";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { choose, openChoices } from "@/test/choices";
import { settingsWith } from "@/test/settings";

import { LogViewer } from "./LogViewer";

import "@/styles/global.css";

const entry = (over: Partial<Entry>): Entry => ({
  timestamp: "2026-09-30T14:05:09.123Z",
  level: "info",
  source: "arden_desktop::window",
  message: "window created",
  code: null,
  ...over,
});

const entries: Entry[] = [
  entry({
    level: "error",
    source: "arden_settings::store",
    message: "save failed",
    code: "ARD-SET-001",
  }),
  entry({ level: "warn", source: "arden_desktop::webview", message: "web engine stopped" }),
  entry({ level: "info", message: "window created" }),
  entry({ level: "debug", source: "arden_settings::service", message: "settings changed" }),
];

/** What Rust reads: entries, or a whole read, or a failure (a thrown code). */
type Read = Entry[] | LogRead;

function startApp(read: () => Read | Promise<Read> = () => entries) {
  Object.assign(globalThis, { isTauri: true });
  const calls: string[] = [];
  mockIPC(
    async (command) => {
      calls.push(command);
      if (command === "read_logs") {
        const answer = await read();
        return Array.isArray(answer) ? { entries: answer, unreadable: 0, limited: false } : answer;
      }
      if (command === "get_settings") return settingsWith();
      return null;
    },
    { shouldMockEvents: true },
  );
  return calls;
}

/** What a command that fails throws, as it reaches the page. */
const failure = (code: string) =>
  JSON.stringify({ code, messageKey: `errors.${code}`, details: null });

function renderViewer() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <LogViewer />
    </QueryClientProvider>,
  );
}

const rows = () => screen.getAllByRole("row").slice(1);

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("The log viewer", () => {
  it("lists the entries, with their level, source and error code", async () => {
    startApp();
    renderViewer();

    await screen.findByRole("table");
    expect(rows()).toHaveLength(4);
    const first = within(screen.getAllByRole("row")[1] ?? document.body);
    expect(first.getByText("Error")).toBeVisible();
    expect(first.getByText("arden_settings::store")).toBeVisible();
    expect(first.getByText(/save failed/)).toBeVisible();
    expect(first.getByText("(ARD-SET-001)")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("Entries 1–4 of 4.");
  });

  it("says so when there are no entries at all", async () => {
    startApp(() => []);
    renderViewer();

    expect(await screen.findByText("There are no log entries yet.")).toBeVisible();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("filters by level, showing that level and the more serious ones", async () => {
    startApp();
    const user = userEvent.setup();
    renderViewer();
    await screen.findByRole("table");

    await choose(user, screen.getByLabelText("Level"), "Warning");

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent("Entries 1–2 of 2.");
    });
    expect(rows()).toHaveLength(2);
    expect(screen.queryByText("window created")).toBeNull();
  });

  it("filters by source", async () => {
    startApp();
    const user = userEvent.setup();
    renderViewer();
    await screen.findByRole("table");

    await choose(user, screen.getByLabelText("Source"), "arden_settings::service");

    expect(rows()).toHaveLength(1);
    expect(screen.getByText("settings changed")).toBeVisible();
  });

  it("filters by the words typed, and says when nothing matches", async () => {
    startApp();
    const user = userEvent.setup();
    renderViewer();
    await screen.findByRole("table");

    await user.type(screen.getByLabelText("Search the messages"), "web engine");
    expect(rows()).toHaveLength(1);

    await user.type(screen.getByLabelText("Search the messages"), " zzz");
    expect(await screen.findByText("No entry matches.")).toBeVisible();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("reads the files again on Refresh", async () => {
    let current = entries.slice(0, 1);
    const calls = startApp(() => current);
    const user = userEvent.setup();
    renderViewer();
    await screen.findByRole("table");
    expect(rows()).toHaveLength(1);

    current = entries;
    await user.click(screen.getByRole("button", { name: "Refresh" }));

    await waitFor(() => {
      expect(rows()).toHaveLength(4);
    });
    expect(calls.filter((command) => command === "read_logs").length).toBeGreaterThanOrEqual(2);
  });

  it("shows the entries a page at a time, with never more than a page in the table (F-368)", async () => {
    const many = Array.from({ length: 450 }, (_, index) => entry({ message: `line ${index}` }));
    startApp(() => many);
    const user = userEvent.setup();
    renderViewer();
    await screen.findByRole("table");
    expect(rows()).toHaveLength(200);
    expect(screen.getByRole("status")).toHaveTextContent("Entries 1–200 of 450.");
    expect(screen.queryByRole("button", { name: "Newer entries" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Older entries" }));
    expect(rows()).toHaveLength(200);
    expect(screen.getByText("line 200")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("Entries 201–400 of 450.");

    await user.click(screen.getByRole("button", { name: "Older entries" }));
    expect(rows()).toHaveLength(50);
    expect(screen.queryByRole("button", { name: "Older entries" })).toBeNull();
    // The button went: the focus is on what the page says it shows (F-297).
    expect(screen.getByRole("status")).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent("Entries 401–450 of 450.");

    await user.click(screen.getByRole("button", { name: "Newer entries" }));
    expect(screen.getByText("line 200")).toBeVisible();
  });

  it("says when only the newest entries were read, and how many they are (F-368)", async () => {
    // Fewer than the most it reads: the bytes it reads ran out first.
    startApp(() => ({ entries, unreadable: 0, limited: true }));
    renderViewer();

    await screen.findByRole("table");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Entries 1–4 of 4. Only the newest 4 entries are read.",
    );
  });

  it("says how many entries match in a status that stays, as the filters change (F-297)", async () => {
    startApp();
    const user = userEvent.setup();
    renderViewer();
    await screen.findByRole("table");
    const status = screen.getByRole("status");

    await user.type(screen.getByLabelText("Search the messages"), "zzz");

    expect(status).toHaveTextContent("No entry matches.");
    expect(screen.getByRole("status")).toBe(status);
  });

  it("shows a line whose time cannot be read as it is written (F-040)", async () => {
    startApp(() => [entry({ timestamp: "not a time", message: "odd line" }), ...entries]);
    renderViewer();

    await screen.findByRole("table");
    expect(screen.getByText("odd line")).toBeVisible();
    expect(screen.getByText("not a time")).toBeVisible();
    expect(rows()).toHaveLength(5);
  });

  it("says while it reads, and when it could not, with Try again (F-092)", async () => {
    const failing: { fail?: (error: string) => void } = {};
    let times = 0;
    startApp(() => {
      times += 1;
      if (times > 1) return entries;
      return new Promise<Read>((_resolve, reject) => {
        failing.fail = reject;
      });
    });
    const user = userEvent.setup();
    renderViewer();

    expect(await screen.findByRole("status")).toHaveTextContent("Reading the logs…");
    expect(screen.queryByText("There are no log entries yet.")).toBeNull();
    await waitFor(() => {
      expect(failing.fail).toBeDefined();
    });
    failing.fail?.(failure("ARD-APP-001"));
    expect(await screen.findByText(/ARD-APP-001/)).toBeVisible();
    expect(screen.queryByText("There are no log entries yet.")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Try again" }));

    await screen.findByRole("table");
    expect(rows()).toHaveLength(4);
  });

  it("says how many log files could not be read, apart from an empty log (F-092)", async () => {
    startApp(() => ({ entries: [], unreadable: 2, limited: false }));
    renderViewer();

    expect(await screen.findByText("2 log files could not be read.")).toBeVisible();
    expect(screen.queryByText("There are no log entries yet.")).toBeNull();
  });

  it("keeps the entries it has when Refresh fails, and says they may be old (F-092)", async () => {
    let fails = false;
    startApp(() => {
      if (fails) throw failure("ARD-APP-001");
      return entries;
    });
    const user = userEvent.setup();
    renderViewer();
    await screen.findByRole("table");

    fails = true;
    await user.click(screen.getByRole("button", { name: "Refresh" }));

    expect(
      await screen.findByText(
        "The logs could not be read again. These are the entries read before.",
      ),
    ).toBeVisible();
    expect(rows()).toHaveLength(4);
  });

  it("keeps the source chosen when Refresh no longer finds it, with nothing to show (F-268)", async () => {
    let current = entries;
    startApp(() => current);
    const user = userEvent.setup();
    renderViewer();
    await screen.findByRole("table");
    await choose(user, screen.getByLabelText("Source"), "arden_settings::service");

    current = entries.filter((item) => item.source !== "arden_settings::service");
    await user.click(screen.getByRole("button", { name: "Refresh" }));

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent("No entry matches.");
    });
    const source = screen.getByLabelText("Source");
    expect(source).toHaveTextContent("arden_settings::service");
    await openChoices(user, source);
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent(
      "arden_settings::service",
    );
  });

  it("opens the logs folder", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderViewer();

    await user.click(await screen.findByRole("button", { name: "Open logs folder" }));

    await waitFor(() => {
      expect(calls).toContain("open_logs_folder");
    });
  });

  it("has no accessibility violations", async () => {
    startApp();
    const { container } = renderViewer();
    await screen.findByRole("table");

    await expectNoAccessibilityViolations(container);
  });
});
