import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { mockIPC } from "@tauri-apps/api/mocks";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { z } from "zod";

import { Toaster } from "@/components/Toaster";
import { commandDefinitions } from "@/features/commands/registry";
import type { Settings } from "@/ipc/bindings";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { settingsWith } from "@/test/settings";

import { KeyboardTab } from "./KeyboardTab";

import "@/styles/global.css";

const assignCall = z.object({
  command: z.string(),
  replacing: z.string().nullable(),
  shortcut: z.string(),
  take: z.boolean(),
});
const removeCall = z.object({ command: z.string(), shortcut: z.string() });
const resetCall = z.object({ command: z.string().nullable(), take: z.boolean() });

interface Call {
  command: string;
  payload: unknown;
}

/** What the test double does with a change: answer it, refuse it, or hold the answer back. */
type Answer = "save" | "refuse" | Promise<void>;

/**
 * Rust as a test double: it keeps the shortcuts a person set, like the real settings service, and
 * moves a shortcut taken from another command in the same change.
 */
function startApp(shortcuts: Record<string, string[]> = {}, answer: () => Answer = () => "save") {
  Object.assign(globalThis, { isTauri: true });
  let settings: Settings = settingsWith({ keyboard: { shortcuts } });
  const calls: Call[] = [];
  const own = (id: string): readonly string[] =>
    settings.keyboard.shortcuts[id] ??
    commandDefinitions.find((command) => command.id === id)?.shortcuts ??
    [];
  const write = (next: Record<string, string[]>) => {
    settings = settingsWith({
      keyboard: { shortcuts: { ...settings.keyboard.shortcuts, ...next } },
    });
    return settings;
  };
  const answered = async (change: () => Settings) => {
    const how = answer();
    if (how === "refuse") {
      throw { code: "ARD-SET-008", messageKey: "errors.ARD-SET-008", details: "refused" };
    }
    if (how !== "save") await how;
    return change();
  };
  mockIPC(
    (command, payload) => {
      calls.push({ command, payload });
      if (command === "get_settings") return settings;
      if (command === "assign_shortcut") {
        const { command: id, replacing, shortcut, take } = assignCall.parse(payload);
        return answered(() => {
          const moved: Record<string, string[]> = {};
          if (take) {
            for (const other of commandDefinitions) {
              if (other.id !== id && own(other.id).includes(shortcut)) {
                moved[other.id] = own(other.id).filter((existing) => existing !== shortcut);
              }
            }
          }
          const mine = own(id);
          moved[id] =
            replacing === null
              ? [...mine, shortcut]
              : mine.map((existing) => (existing === replacing ? shortcut : existing));
          return write(moved);
        });
      }
      if (command === "remove_shortcut") {
        const { command: id, shortcut } = removeCall.parse(payload);
        return answered(() => write({ [id]: own(id).filter((existing) => existing !== shortcut) }));
      }
      if (command === "reset_shortcuts") {
        const { command: id } = resetCall.parse(payload);
        return answered(() => {
          const rest = Object.fromEntries(
            Object.entries(settings.keyboard.shortcuts).filter(
              ([key]) => id !== null && key !== id,
            ),
          );
          settings = settingsWith({ keyboard: { shortcuts: id === null ? {} : rest } });
          return settings;
        });
      }
      if (command === "log_from_ui") return null;
      return null;
    },
    { shouldMockEvents: true },
  );
  return calls;
}

function renderTab() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <KeyboardTab />
      <Toaster />
    </QueryClientProvider>,
  );
}

const changesOf = (calls: Call[], command: string) =>
  calls.filter((call) => call.command === command).map((call) => call.payload);

const rowOf = (name: string) => screen.getByRole("row", { name: new RegExp(`^${name}`) });

const recordingNote = "Press the new shortcut, or Esc to cancel.";

/** A promise the test settles when it chooses. */
function held() {
  const release: { settle?: () => void } = {};
  const promise = new Promise<void>((resolve) => {
    release.settle = resolve;
  });
  return {
    promise,
    release: () => {
      release.settle?.();
    },
  };
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("Settings → Keyboard", () => {
  it("lists every command with its shortcuts", async () => {
    startApp();
    renderTab();

    await screen.findByRole("row", { name: /Command palette/ });

    expect(screen.getAllByRole("row")).toHaveLength(commandDefinitions.length + 1);
    expect(rowOf("Command palette")).toHaveTextContent("Ctrl+K");
    expect(rowOf("Command palette")).toHaveTextContent("Ctrl+Shift+P");
    expect(rowOf("Toggle sidebar")).toHaveTextContent("Ctrl+B");
    expect(rowOf("Back")).toHaveTextContent("Alt+←");
  });

  it("shows the shortcuts a person changed, and none for a command that was emptied", async () => {
    startApp({ "palette.open": ["Ctrl+Shift+O"], "sidebar.toggle": [] });
    renderTab();

    await waitFor(() => {
      expect(rowOf("Command palette")).toHaveTextContent("Ctrl+Shift+O");
    });
    expect(rowOf("Toggle sidebar")).toHaveTextContent("No shortcut");
  });

  it("can be searched by the name of a command or by a shortcut", async () => {
    startApp();
    const user = userEvent.setup();
    renderTab();
    await screen.findByRole("row", { name: /Command palette/ });

    await user.type(screen.getByRole("searchbox", { name: "Search shortcuts" }), "sidebar");
    expect(screen.getAllByRole("row")).toHaveLength(2);
    expect(rowOf("Toggle sidebar")).toBeVisible();

    await user.clear(screen.getByRole("searchbox", { name: "Search shortcuts" }));
    await user.type(screen.getByRole("searchbox", { name: "Search shortcuts" }), "ctrl+j");
    expect(screen.getAllByRole("row")).toHaveLength(2);
    expect(rowOf("Toggle inspector")).toBeVisible();

    await user.clear(screen.getByRole("searchbox", { name: "Search shortcuts" }));
    await user.type(screen.getByRole("searchbox", { name: "Search shortcuts" }), "qqqq");
    expect(await screen.findByText("No command matches.")).toBeVisible();
  });

  it("records a new shortcut in place of the one that was clicked, and saves it", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab();
    await user.click(
      await screen.findByRole("button", { name: "Change shortcut Ctrl+K for Command palette" }),
    );

    expect(screen.getByText(recordingNote)).toBeVisible();
    await user.keyboard("{Control>}{Shift>}o{/Shift}{/Control}");

    await waitFor(() => {
      expect(changesOf(calls, "assign_shortcut")).toEqual([
        { command: "palette.open", replacing: "Ctrl+K", shortcut: "Ctrl+Shift+O", take: false },
      ]);
    });
    // The focus goes to the new shortcut, which took the place of the one recorded over (F-178).
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Change shortcut Ctrl+Shift+O for Command palette" }),
      ).toHaveFocus();
    });
    expect(screen.queryByText(recordingNote)).toBeNull();
  });

  it("adds a shortcut to a command", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab();
    await user.click(
      await screen.findByRole("button", { name: "Add a shortcut for Toggle sidebar" }),
    );

    await user.keyboard("{Control>}{Alt>}{/Alt}{/Control}");
    await user.keyboard("{Alt>}s{/Alt}");

    await waitFor(() => {
      expect(changesOf(calls, "assign_shortcut")).toEqual([
        { command: "sidebar.toggle", replacing: null, shortcut: "Alt+S", take: false },
      ]);
    });
  });

  it("removes a shortcut", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab();

    await user.click(
      await screen.findByRole("button", {
        name: "Remove shortcut Ctrl+Shift+P from Command palette",
      }),
    );

    await waitFor(() => {
      expect(changesOf(calls, "remove_shortcut")).toEqual([
        { command: "palette.open", shortcut: "Ctrl+Shift+P" },
      ]);
    });
    // The removed shortcut's button is gone; the row's Add button, which stays, has the focus.
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Add a shortcut for Command palette" }),
      ).toHaveFocus();
    });
  });

  it("stops recording on Esc and changes nothing", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab();
    await user.click(
      await screen.findByRole("button", { name: "Change shortcut Ctrl+B for Toggle sidebar" }),
    );

    await user.keyboard("{Escape}");

    expect(screen.queryByText(recordingNote)).toBeNull();
    expect(changesOf(calls, "assign_shortcut")).toEqual([]);
    expect(
      screen.getByRole("button", { name: "Change shortcut Ctrl+B for Toggle sidebar" }),
    ).toHaveFocus();
  });

  it("does not run a command when its shortcut is pressed to record it", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    const pressed = vi.fn<(event: KeyboardEvent) => void>();
    window.addEventListener("keydown", pressed);
    renderTab();
    await user.click(
      await screen.findByRole("button", { name: "Change shortcut Ctrl+B for Toggle sidebar" }),
    );

    await user.keyboard("{Control>}b{/Control}");

    window.removeEventListener("keydown", pressed);
    expect(pressed).not.toHaveBeenCalled();
    expect(changesOf(calls, "assign_shortcut")).toEqual([]);
  });

  it.each([
    ["{Alt>}{F4}{/Alt}", "The system keeps Alt+F4 for itself"],
    ["{Control>}c{/Control}", "Ctrl+C edits text in every text field"],
    [
      "{Control>}{Alt>}k{/Alt}{/Control}",
      "Many keyboards type characters with Ctrl and Alt together",
    ],
    ["k", "K would take over typing"],
  ])("refuses %s before saving, and keeps listening for another", async (keys, message) => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab();
    await user.click(
      await screen.findByRole("button", { name: "Change shortcut Ctrl+B for Toggle sidebar" }),
    );

    await user.keyboard(keys);

    expect(await screen.findByText((text) => text.includes(message))).toBeVisible();
    expect(changesOf(calls, "assign_shortcut")).toEqual([]);
    await user.keyboard("{Control>}m{/Control}");
    await waitFor(() => {
      expect(changesOf(calls, "assign_shortcut")).toEqual([
        { command: "sidebar.toggle", replacing: "Ctrl+B", shortcut: "Ctrl+M", take: false },
      ]);
    });
  });

  it("flags a shortcut another command has, and saves nothing until told to", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab();
    await user.click(
      await screen.findByRole("button", { name: "Change shortcut Ctrl+K for Command palette" }),
    );

    await user.keyboard("{Control>}j{/Control}");

    expect(await screen.findByText("Ctrl+J is already used by Toggle inspector.")).toBeVisible();
    expect(changesOf(calls, "assign_shortcut")).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(changesOf(calls, "assign_shortcut")).toEqual([]);
    expect(screen.queryByText("Ctrl+J is already used by Toggle inspector.")).toBeNull();
    expect(rowOf("Toggle inspector")).toHaveTextContent("Ctrl+J");
  });

  it("moves the shortcut from the other command when told to use it here instead", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab();
    await user.click(
      await screen.findByRole("button", { name: "Change shortcut Ctrl+K for Command palette" }),
    );
    await user.keyboard("{Control>}j{/Control}");

    await user.click(await screen.findByRole("button", { name: "Use it here instead" }));

    // One change: the shortcut moves, or neither command changes (F-115).
    await waitFor(() => {
      expect(changesOf(calls, "assign_shortcut")).toEqual([
        { command: "palette.open", replacing: "Ctrl+K", shortcut: "Ctrl+J", take: true },
      ]);
    });
    await waitFor(() => {
      expect(rowOf("Toggle inspector")).toHaveTextContent("No shortcut");
    });
  });

  it("resets one command, and only that one", async () => {
    const calls = startApp({ "palette.open": ["Ctrl+Shift+O"], "sidebar.toggle": [] });
    const user = userEvent.setup();
    renderTab();

    const reset = await screen.findByRole("button", {
      name: "Reset the shortcuts of Command palette",
    });
    // It says Reset, not the setting row's "Reset {{name}} to its default" with no name.
    expect(reset.textContent).toBe("Reset");
    await user.click(reset);

    await waitFor(() => {
      expect(changesOf(calls, "reset_shortcuts")).toEqual([
        { command: "palette.open", take: false },
      ]);
    });
    await waitFor(() => {
      expect(rowOf("Command palette")).toHaveTextContent("Ctrl+K");
    });
    expect(rowOf("Toggle sidebar")).toHaveTextContent("No shortcut");
    expect(
      screen.queryByRole("button", { name: "Reset the shortcuts of Command palette" }),
    ).toBeNull();
  });

  it("resets every command at once, and offers it only when something was changed", async () => {
    const calls = startApp({ "palette.open": ["Ctrl+Shift+O"], "sidebar.toggle": [] });
    const user = userEvent.setup();
    renderTab();
    const resetAll = await screen.findByRole("button", { name: "Reset all shortcuts" });
    await waitFor(() => {
      expect(resetAll).toBeEnabled();
    });

    await user.click(resetAll);

    await waitFor(() => {
      expect(changesOf(calls, "reset_shortcuts")).toEqual([{ command: null, take: false }]);
    });
    await waitFor(() => {
      expect(rowOf("Toggle sidebar")).toHaveTextContent("Ctrl+B");
    });
    expect(screen.getByRole("button", { name: "Reset all shortcuts" })).toBeDisabled();
  });

  it("says it is saving a reset of every command beside Reset all, not in a command's row", async () => {
    const saving = held();
    startApp({ "sidebar.toggle": [] }, () => saving.promise);
    const user = userEvent.setup();
    renderTab();
    const resetAll = await screen.findByRole("button", { name: "Reset all shortcuts" });
    await waitFor(() => {
      expect(resetAll).toBeEnabled();
    });

    await user.click(resetAll);

    expect(await screen.findByText("Saving…")).toBeVisible();
    expect(rowOf("Command palette")).not.toHaveTextContent("Saving…");
    saving.release();
    await waitFor(() => {
      expect(screen.getByRole("searchbox", { name: "Search shortcuts" })).toHaveFocus();
    });
    expect(screen.queryByText("Saving…")).toBeNull();
  });

  it("keeps the old shortcut, and keeps recording, when the change is refused (F-053)", async () => {
    startApp({}, () => "refuse");
    const user = userEvent.setup();
    renderTab();
    await user.click(
      await screen.findByRole("button", { name: "Change shortcut Ctrl+K for Command palette" }),
    );

    await user.keyboard("{Control>}{Shift>}o{/Shift}{/Control}");

    // The notice fades in.
    const notice = await screen.findByText("ARD-SET-008", { exact: false });
    await waitFor(() => {
      expect(notice).toBeVisible();
    });
    await waitFor(() => {
      expect(screen.getByText(recordingNote)).toBeVisible();
    });
    expect(rowOf("Command palette")).not.toHaveTextContent("Ctrl+Shift+O");
    expect(screen.getByRole("button", { name: "Press keys… for Command palette" })).toHaveFocus();
  });

  it("records only while its own control has the focus (F-179)", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab();
    await user.click(
      await screen.findByRole("button", { name: "Change shortcut Ctrl+B for Toggle sidebar" }),
    );

    await user.click(screen.getByRole("searchbox", { name: "Search shortcuts" }));
    await user.keyboard("{Control>}m{/Control}");

    expect(screen.queryByText(recordingNote)).toBeNull();
    expect(changesOf(calls, "assign_shortcut")).toEqual([]);
  });

  it("lets Tab leave the recording, and offers a Cancel button (F-179)", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab();
    await user.click(
      await screen.findByRole("button", { name: "Change shortcut Ctrl+B for Toggle sidebar" }),
    );
    expect(screen.getByRole("button", { name: "Cancel" })).toBeVisible();

    await user.tab();

    expect(screen.queryByText(recordingNote)).toBeNull();
    expect(changesOf(calls, "assign_shortcut")).toEqual([]);
  });

  it("takes one shortcut per recording: a held key and keys pressed while it saves do nothing (F-125)", async () => {
    const saving = held();
    const calls = startApp({}, () => saving.promise);
    const user = userEvent.setup();
    renderTab();
    const chip = await screen.findByRole("button", {
      name: "Change shortcut Ctrl+B for Toggle sidebar",
    });
    await user.click(chip);

    fireEvent.keyDown(chip, { key: "m", code: "KeyM", ctrlKey: true, repeat: true });
    expect(changesOf(calls, "assign_shortcut")).toEqual([]);
    fireEvent.keyDown(chip, { key: "m", code: "KeyM", ctrlKey: true });
    fireEvent.keyDown(chip, { key: "n", code: "KeyN", ctrlKey: true });

    await waitFor(() => {
      expect(changesOf(calls, "assign_shortcut")).toHaveLength(1);
    });
    expect(screen.getByRole("button", { name: "Reset all shortcuts" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Remove shortcut Ctrl+K from Command palette" }),
    ).toBeDisabled();
    saving.release();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Change shortcut Ctrl+M for Toggle sidebar" }),
      ).toHaveFocus();
    });
    expect(changesOf(calls, "assign_shortcut")).toEqual([
      { command: "sidebar.toggle", replacing: "Ctrl+B", shortcut: "Ctrl+M", take: false },
    ]);
  });

  it("asks before a reset takes back a default another command has now (F-121)", async () => {
    const calls = startApp({
      "sidebar.toggle": ["Ctrl+Shift+B"],
      "palette.open": ["Ctrl+K", "Ctrl+B"],
    });
    const user = userEvent.setup();
    renderTab();

    await user.click(
      await screen.findByRole("button", { name: "Reset the shortcuts of Toggle sidebar" }),
    );

    expect(await screen.findByText("Ctrl+B is now used by Command palette.")).toBeVisible();
    expect(changesOf(calls, "reset_shortcuts")).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Reset anyway" }));
    await waitFor(() => {
      expect(changesOf(calls, "reset_shortcuts")).toEqual([
        { command: "sidebar.toggle", take: true },
      ]);
    });
  });

  it("keeps its buttons out of the status it announces (F-304)", async () => {
    startApp();
    const user = userEvent.setup();
    renderTab();
    await user.click(
      await screen.findByRole("button", { name: "Change shortcut Ctrl+K for Command palette" }),
    );
    await user.keyboard("{Control>}j{/Control}");

    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("Ctrl+J is already used by Toggle inspector.");
    expect(within(status).queryAllByRole("button")).toEqual([]);
    const choices = screen.getByRole("group", { name: "Choices for Ctrl+J" });
    expect(within(choices).getByRole("button", { name: "Use it here instead" })).toBeVisible();
    expect(within(choices).getByRole("button", { name: "Cancel" })).toBeVisible();
  });

  it("has no accessibility violations, also while a shortcut is being recorded", async () => {
    startApp({ "palette.open": ["Ctrl+Shift+O"] });
    const user = userEvent.setup();
    const { container } = renderTab();
    await screen.findByRole("button", { name: "Reset the shortcuts of Command palette" });
    await expectNoAccessibilityViolations(container);

    await user.click(
      screen.getByRole("button", { name: "Change shortcut Ctrl+B for Toggle sidebar" }),
    );
    await user.keyboard("{Control>}j{/Control}");
    await screen.findByText("Ctrl+J is already used by Toggle inspector.");

    await expectNoAccessibilityViolations(container);
    expect(within(container).getByRole("button", { name: "Use it here instead" })).toBeVisible();
  });
});

/** Where the text of a cell starts: at its left, or at its right in right to left. */
function start(cell: Element, dir: string) {
  const text = document.createRange();
  text.selectNodeContents(cell);
  const box = text.getBoundingClientRect();
  return dir === "rtl" ? box.right : box.left;
}

describe("the columns' titles (#400)", () => {
  afterEach(() => {
    document.documentElement.removeAttribute("dir");
  });

  it.each(["ltr", "rtl"])("stand where their columns start, in %s", async (dir) => {
    document.documentElement.dir = dir;
    startApp();
    renderTab();
    const [titles, first] = await screen.findAllByRole("row");
    if (!titles || !first) throw new Error("the table has no rows");

    for (const column of [0, 1]) {
      const title = titles.children[column]!;
      const cell = first.children[column]!;
      expect(Math.abs(start(title, dir) - start(cell, dir)), title.textContent).toBeLessThan(1);
    }
  });
});
