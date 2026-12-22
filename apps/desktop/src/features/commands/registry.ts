import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  BlocksIcon,
  CommandIcon,
  FileDiffIcon,
  FolderOpenIcon,
  ChevronsLeftIcon,
  ChevronsRightIcon,
  KeyboardIcon,
  FolderInputIcon,
  FolderPlusIcon,
  LinkIcon,
  CopyPlusIcon,
  MaximizeIcon,
  MessageSquareDotIcon,
  PanelBottomIcon,
  PanelLeftIcon,
  PanelRightIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  Rows3Icon,
  ShieldIcon,
  RotateCcwIcon,
  SettingsIcon,
  SquareIcon,
  SquarePenIcon,
  SquareTerminalIcon,
  Trash2Icon,
  TextCursorInputIcon,
  ZoomInIcon,
  ZoomOutIcon,
  type LucideIcon,
} from "lucide-react";

import { canonicalShortcut } from "./shortcuts";

/** The identity of every command. Later tickets add theirs here. */
export type CommandId =
  | "palette.open"
  | "session.new"
  | "session.newLinked"
  | "session.copy"
  | "session.addFolder"
  | "session.moveFolder"
  | "folder.open"
  | "reply.stop"
  | "permissionMode.next"
  | "session.rename"
  | "session.pin"
  | "session.unpin"
  | "session.archive"
  | "session.unarchive"
  | "session.delete"
  | "session.nextWaiting"
  | "archived.open"
  | "plugins.open"
  | "claudeCode.open"
  | "settings.open"
  | "sidebar.toggle"
  | "inspector.toggle"
  | "changes.show"
  | "statusBar.toggle"
  | "rowDetail.next"
  | "messageBox.focus"
  | "window.fullScreen"
  | "shortcuts.show"
  | "navigate.back"
  | "navigate.forward"
  | "zoom.in"
  | "zoom.out"
  | "zoom.reset"
  | "focus.next"
  | "focus.previous";

/** The groups the command palette and the cheat sheet list commands in, in this order. */
export const commandGroups = ["session", "goTo", "view"] as const;

export type CommandGroup = (typeof commandGroups)[number];

export interface CommandDefinition {
  id: CommandId;
  /** The key of the command's name in the language file. */
  labelKey:
    | "commands.paletteOpen"
    | "commands.sessionNew"
    | "commands.folderOpen"
    | "commands.sessionNewLinked"
    | "commands.sessionCopy"
    | "commands.sessionAddFolder"
    | "commands.sessionMoveFolder"
    | "commands.replyStop"
    | "commands.permissionModeNext"
    | "commands.sessionRename"
    | "commands.sessionPin"
    | "commands.sessionUnpin"
    | "commands.sessionArchive"
    | "commands.sessionUnarchive"
    | "commands.sessionDelete"
    | "commands.sessionNextWaiting"
    | "commands.archivedOpen"
    | "commands.pluginsOpen"
    | "commands.claudeCodeOpen"
    | "commands.settingsOpen"
    | "commands.sidebarToggle"
    | "commands.inspectorToggle"
    | "commands.changesShow"
    | "commands.statusBarToggle"
    | "commands.rowDetailNext"
    | "commands.messageBoxFocus"
    | "commands.windowFullScreen"
    | "commands.shortcutsShow"
    | "commands.navigateBack"
    | "commands.navigateForward"
    | "commands.zoomIn"
    | "commands.zoomOut"
    | "commands.zoomReset"
    | "commands.focusNext"
    | "commands.focusPrevious";
  icon: LucideIcon;
  /** Where the command is listed in the command palette and the cheat sheet. */
  group: CommandGroup;
  /**
   * Default shortcuts, the first being the one shown. They never use Ctrl+Alt with a letter (AltGr
   * types characters on many layouts), the Windows key, or a key Windows reserves; a test checks it.
   */
  shortcuts: readonly string[];
}

/**
 * Every command the app has. The command palette, the cheat sheet, tooltips and the Keyboard
 * settings tab all read this list, so a command is defined once and shows up everywhere.
 */
export const commandDefinitions = [
  {
    id: "palette.open",
    group: "goTo",
    labelKey: "commands.paletteOpen",
    icon: CommandIcon,
    shortcuts: ["Ctrl+K", "Ctrl+Shift+P"],
  },
  {
    id: "session.new",
    group: "session",
    labelKey: "commands.sessionNew",
    icon: SquarePenIcon,
    shortcuts: ["Ctrl+N"],
  },
  {
    id: "folder.open",
    group: "session",
    labelKey: "commands.folderOpen",
    icon: FolderOpenIcon,
    shortcuts: ["Ctrl+O"],
  },
  {
    id: "session.newLinked",
    group: "session",
    labelKey: "commands.sessionNewLinked",
    icon: LinkIcon,
    shortcuts: ["Ctrl+Shift+N"],
  },
  {
    id: "session.copy",
    group: "session",
    labelKey: "commands.sessionCopy",
    icon: CopyPlusIcon,
    shortcuts: [],
  },
  {
    id: "session.addFolder",
    group: "session",
    labelKey: "commands.sessionAddFolder",
    icon: FolderPlusIcon,
    shortcuts: [],
  },
  {
    id: "session.moveFolder",
    group: "session",
    labelKey: "commands.sessionMoveFolder",
    icon: FolderInputIcon,
    shortcuts: [],
  },
  {
    id: "reply.stop",
    group: "session",
    labelKey: "commands.replyStop",
    icon: SquareIcon,
    shortcuts: ["Escape"],
  },
  {
    id: "permissionMode.next",
    group: "session",
    labelKey: "commands.permissionModeNext",
    icon: ShieldIcon,
    shortcuts: ["Ctrl+Shift+M"],
  },
  {
    id: "session.rename",
    group: "session",
    labelKey: "commands.sessionRename",
    icon: PencilIcon,
    shortcuts: ["F2"],
  },
  {
    id: "session.pin",
    group: "session",
    labelKey: "commands.sessionPin",
    icon: PinIcon,
    shortcuts: [],
  },
  {
    id: "session.unpin",
    group: "session",
    labelKey: "commands.sessionUnpin",
    icon: PinOffIcon,
    shortcuts: [],
  },
  {
    id: "session.archive",
    group: "session",
    labelKey: "commands.sessionArchive",
    icon: ArchiveIcon,
    shortcuts: [],
  },
  {
    id: "session.unarchive",
    group: "session",
    labelKey: "commands.sessionUnarchive",
    icon: ArchiveRestoreIcon,
    shortcuts: [],
  },
  {
    id: "session.delete",
    group: "session",
    labelKey: "commands.sessionDelete",
    icon: Trash2Icon,
    shortcuts: [],
  },
  {
    id: "session.nextWaiting",
    group: "goTo",
    labelKey: "commands.sessionNextWaiting",
    icon: MessageSquareDotIcon,
    shortcuts: [],
  },
  {
    id: "archived.open",
    group: "goTo",
    labelKey: "commands.archivedOpen",
    icon: ArchiveIcon,
    shortcuts: [],
  },
  {
    id: "plugins.open",
    group: "goTo",
    labelKey: "commands.pluginsOpen",
    icon: BlocksIcon,
    // No default: Ctrl with a key that edits text is refused, and VS Code's Ctrl+Shift+X uses X
    // (plan section 6.4). It can be bound.
    shortcuts: [],
  },
  {
    id: "claudeCode.open",
    group: "goTo",
    labelKey: "commands.claudeCodeOpen",
    icon: SquareTerminalIcon,
    shortcuts: [],
  },
  {
    id: "settings.open",
    group: "goTo",
    labelKey: "commands.settingsOpen",
    icon: SettingsIcon,
    shortcuts: ["Ctrl+,"],
  },
  {
    id: "sidebar.toggle",
    group: "view",
    labelKey: "commands.sidebarToggle",
    icon: PanelLeftIcon,
    shortcuts: ["Ctrl+B"],
  },
  {
    id: "inspector.toggle",
    group: "view",
    labelKey: "commands.inspectorToggle",
    icon: PanelRightIcon,
    shortcuts: ["Ctrl+J"],
  },
  {
    id: "changes.show",
    group: "view",
    labelKey: "commands.changesShow",
    icon: FileDiffIcon,
    shortcuts: [],
  },
  {
    id: "statusBar.toggle",
    group: "view",
    labelKey: "commands.statusBarToggle",
    icon: PanelBottomIcon,
    shortcuts: [],
  },
  {
    id: "rowDetail.next",
    group: "view",
    labelKey: "commands.rowDetailNext",
    icon: Rows3Icon,
    shortcuts: [],
  },
  {
    id: "messageBox.focus",
    group: "session",
    labelKey: "commands.messageBoxFocus",
    icon: TextCursorInputIcon,
    shortcuts: ["Ctrl+L"],
  },
  {
    id: "window.fullScreen",
    group: "view",
    labelKey: "commands.windowFullScreen",
    icon: MaximizeIcon,
    shortcuts: ["F11"],
  },
  {
    id: "shortcuts.show",
    group: "goTo",
    labelKey: "commands.shortcutsShow",
    icon: KeyboardIcon,
    shortcuts: ["Ctrl+/"],
  },
  {
    id: "navigate.back",
    group: "goTo",
    labelKey: "commands.navigateBack",
    icon: ArrowLeftIcon,
    shortcuts: ["Alt+ArrowLeft"],
  },
  {
    id: "navigate.forward",
    group: "goTo",
    labelKey: "commands.navigateForward",
    icon: ArrowRightIcon,
    shortcuts: ["Alt+ArrowRight"],
  },
  {
    id: "zoom.in",
    group: "view",
    labelKey: "commands.zoomIn",
    icon: ZoomInIcon,
    shortcuts: ["Ctrl+="],
  },
  {
    id: "zoom.out",
    group: "view",
    labelKey: "commands.zoomOut",
    icon: ZoomOutIcon,
    shortcuts: ["Ctrl+-"],
  },
  {
    id: "zoom.reset",
    group: "view",
    labelKey: "commands.zoomReset",
    icon: RotateCcwIcon,
    shortcuts: ["Ctrl+0"],
  },
  {
    id: "focus.next",
    group: "goTo",
    labelKey: "commands.focusNext",
    icon: ChevronsRightIcon,
    shortcuts: ["F6"],
  },
  {
    id: "focus.previous",
    group: "goTo",
    labelKey: "commands.focusPrevious",
    icon: ChevronsLeftIcon,
    shortcuts: ["Shift+F6"],
  },
] as const satisfies readonly CommandDefinition[];

/** The most shortcuts one command can have. Rust keeps to the same number. */
export const MAX_SHORTCUTS_PER_COMMAND = 3;

/**
 * The shortcuts a command has: the ones a person set (which may be none), or else the defaults.
 * `changed` is what the settings hold for the commands that were changed. What is not a shortcut,
 * as a hand edit can leave, is left out; a list with nothing else in it gives the defaults, as Rust
 * reads it (ADR 0102).
 */
export function effectiveShortcuts(
  definition: CommandDefinition,
  changed: Partial<Record<string, readonly string[]>>,
): readonly string[] {
  const own = changed[definition.id];
  if (own === undefined) return definition.shortcuts;
  const readable = own.flatMap((text) => canonicalShortcut(text) ?? []);
  return readable.length === 0 && own.length > 0 ? definition.shortcuts : readable;
}

/** The shortcuts in the settings that are not shortcuts, each with its command. */
export function unreadableShortcuts(
  changed: Partial<Record<string, readonly string[]>>,
): { command: string; text: string }[] {
  return Object.entries(changed).flatMap(([command, own = []]) =>
    own.filter((text) => canonicalShortcut(text) === undefined).map((text) => ({ command, text })),
  );
}

export function definitionOf(id: CommandId): CommandDefinition {
  const definition = commandDefinitions.find((command) => command.id === id);
  if (!definition) throw new Error(`there is no command "${id}"`);
  return definition;
}
