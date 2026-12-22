import { resources } from "@/i18n";
import { defaultShortcuts } from "@/ipc/defaults.gen";

import { commandDefinitions } from "./registry";
import { matchesShortcut, parseShortcut } from "./shortcuts";

/**
 * Every command's default shortcuts, from the plan's table (section 6.4): the independent source. A
 * command the table lists as "none" has none. The test compares the whole table, so a default added
 * or changed in one place and not the other fails it (#307, F-420).
 */
const planned: Record<string, readonly string[]> = {
  "palette.open": ["Ctrl+K", "Ctrl+Shift+P"],
  "session.new": ["Ctrl+N"],
  "session.newLinked": ["Ctrl+Shift+N"],
  "folder.open": ["Ctrl+O"],
  "session.rename": ["F2"],
  "session.copy": [],
  "session.addFolder": [],
  "session.moveFolder": [],
  "session.pin": [],
  "session.unpin": [],
  "session.archive": [],
  "session.unarchive": [],
  "session.delete": [],
  "session.nextWaiting": [],
  "archived.open": [],
  "settings.open": ["Ctrl+,"],
  "plugins.open": [],
  "claudeCode.open": [],
  "sidebar.toggle": ["Ctrl+B"],
  "inspector.toggle": ["Ctrl+J"],
  "changes.show": [],
  "statusBar.toggle": [],
  "rowDetail.next": [],
  "permissionMode.next": ["Ctrl+Shift+M"],
  "messageBox.focus": ["Ctrl+L"],
  "reply.stop": ["Escape"],
  "focus.next": ["F6"],
  "focus.previous": ["Shift+F6"],
  "navigate.back": ["Alt+ArrowLeft"],
  "navigate.forward": ["Alt+ArrowRight"],
  "zoom.in": ["Ctrl+="],
  "zoom.out": ["Ctrl+-"],
  "zoom.reset": ["Ctrl+0"],
  "shortcuts.show": ["Ctrl+/"],
  "window.fullScreen": ["F11"],
};

/** Shortcuts that Windows keeps for itself. An app that takes them breaks the system. */
const reservedByWindows = [
  "Alt+F4",
  "Alt+Space",
  "Alt+Tab",
  "Alt+Escape",
  "Ctrl+Escape",
  "Ctrl+Shift+Escape",
  "Ctrl+Alt+Delete",
  "Alt+Shift+Tab",
];

const allShortcuts = commandDefinitions.flatMap((command) =>
  command.shortcuts.map((shortcut) => ({ id: command.id, shortcut })),
);

describe("the default shortcuts", () => {
  it("are every one in the plan's table, and no other", () => {
    expect(
      Object.fromEntries(commandDefinitions.map((command) => [command.id, command.shortcuts])),
    ).toEqual(planned);
  });

  it("are Rust's, which checks a shortcut against every command's (ADR 0102)", () => {
    expect(
      Object.fromEntries(commandDefinitions.map((command) => [command.id, command.shortcuts])),
    ).toEqual(defaultShortcuts);
  });

  it("belong to commands with unique ids", () => {
    const ids = commandDefinitions.map((command) => command.id);

    expect(new Set(ids).size).toBe(ids.length);
  });

  it("are each used by one command only", () => {
    const written = allShortcuts.map(({ shortcut }) => shortcut.toLowerCase());

    expect(new Set(written).size).toBe(written.length);
  });

  it("never use Ctrl+Alt with a letter, which is how Windows types characters on many layouts (AltGr)", () => {
    for (const { id, shortcut } of allShortcuts) {
      const parsed = parseShortcut(shortcut);
      expect(parsed, `${id}: ${shortcut}`).toBeDefined();
      expect(parsed?.ctrl && parsed.alt, `${id}: ${shortcut}`).toBe(false);
    }
  });

  it("never use a key Windows reserves", () => {
    const reserved = reservedByWindows.map((shortcut) => shortcut.toLowerCase());

    for (const { id, shortcut } of allShortcuts) {
      expect(reserved, `${id}: ${shortcut}`).not.toContain(shortcut.toLowerCase());
    }
  });

  it("never use the Windows key", () => {
    for (const { shortcut } of allShortcuts) {
      expect(shortcut.toLowerCase()).not.toMatch(/\b(win|meta|cmd)\b/);
    }
  });

  it("can each be matched by pressing the keys they name", () => {
    for (const { id, shortcut } of allShortcuts) {
      const parsed = parseShortcut(shortcut);
      if (!parsed) throw new Error(`${id}: ${shortcut} is not a shortcut`);
      const key = parsed.key.length === 1 ? parsed.key : (shortcut.split("+").pop() ?? "");
      const press = {
        key,
        code: "",
        ctrlKey: parsed.ctrl,
        altKey: parsed.alt,
        shiftKey: parsed.shift,
        metaKey: false,
        isComposing: false,
      };

      expect(matchesShortcut(press, parsed), `${id}: ${shortcut}`).toBe(true);
    }
  });
});

describe("every command", () => {
  it("has a label in the language file", () => {
    const strings: object = resources["en-US"].translation.commands;

    for (const command of commandDefinitions) {
      const name = command.labelKey.slice("commands.".length);
      expect(Reflect.get(strings, name), command.id).toBeTruthy();
    }
  });
});

describe("the groups", () => {
  /** Where each command belongs in the command palette and the cheat sheet (ADR 0032). */
  const grouped: Record<string, string> = {
    "session.new": "session",
    "session.newLinked": "session",
    "session.copy": "session",
    "session.addFolder": "session",
    "session.moveFolder": "session",
    "folder.open": "session",
    "reply.stop": "session",
    "permissionMode.next": "session",
    "session.rename": "session",
    "session.pin": "session",
    "session.unpin": "session",
    "session.archive": "session",
    "session.unarchive": "session",
    "session.delete": "session",
    "session.nextWaiting": "goTo",
    "archived.open": "goTo",
    "messageBox.focus": "session",
    "palette.open": "goTo",
    "plugins.open": "goTo",
    "claudeCode.open": "goTo",
    "settings.open": "goTo",
    "shortcuts.show": "goTo",
    "navigate.back": "goTo",
    "navigate.forward": "goTo",
    "focus.next": "goTo",
    "focus.previous": "goTo",
    "sidebar.toggle": "view",
    "inspector.toggle": "view",
    "changes.show": "view",
    "statusBar.toggle": "view",
    "rowDetail.next": "view",
    "window.fullScreen": "view",
    "zoom.in": "view",
    "zoom.out": "view",
    "zoom.reset": "view",
  };

  it("puts every command in its group", () => {
    expect(
      Object.fromEntries(commandDefinitions.map((command) => [command.id, command.group])),
    ).toEqual(grouped);
  });

  it("names every group in the language file", () => {
    for (const group of new Set(Object.values(grouped))) {
      expect(resources["en-US"].translation.commandGroups, group).toHaveProperty(group);
    }
  });
});
