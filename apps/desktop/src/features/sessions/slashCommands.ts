import type { Catalog, Effort, Model, SlashCommand } from "@/ipc/bindings";

/**
 * The commands that only make sense in Claude Code's own terminal, until it has said which: what
 * it said in 2.1.292. Claude Code's own list replaces this (ADR 0042).
 */
const terminalBefore = ["doctor", "color", "focus", "reload-plugins"];
/** Internal commands of Claude Code that are not for a person to run. */
const internal = (name: string) => name.startsWith("__") || name === "workflow-launch-exec";

/** The letters of a name without what separates its words, in lower case. */
const compact = (text: string) => text.toLowerCase().replaceAll(/[:_-]/g, "");

/** How well a command's names match the letters typed: 0 is the best, null is no match. */
function rank(command: SlashCommand, letters: string): number | null {
  if (letters === "") return 0;
  if (compact(command.name).startsWith(letters)) return 0;
  if (command.aliases.some((alias) => compact(alias).startsWith(letters))) return 1;
  const words = command.name.split(/[:_-]/);
  if (words.some((word) => compact(word).startsWith(letters))) return 2;
  return null;
}

/**
 * The commands that match what was typed after the slash, as Claude Code's own menu matches them
 * (ADR 0042): the start of a name, an alias, or a word within a name, ignoring `:`, `_` and `-`
 * and the case. Those that start with the letters come first; Claude Code's order is kept within
 * each kind. Internal commands and those that are bound to a terminal are left out.
 */
export function filterSlashCommands(
  commands: readonly SlashCommand[],
  terminalCommands: readonly string[],
  query: string,
): SlashCommand[] {
  const hidden = terminalCommands.length > 0 ? terminalCommands : terminalBefore;
  const letters = compact(query);
  return commands
    .filter((command) => !internal(command.name) && !hidden.includes(command.name))
    .map((command, order) => ({ command, order, rank: rank(command, letters) }))
    .filter(
      (match): match is { command: SlashCommand; order: number; rank: number } =>
        match.rank !== null,
    )
    .toSorted((a, b) => a.rank - b.rank || a.order - b.order)
    .map((match) => match.command);
}

/** Where a command comes from, for the menu to say. */
export type Source =
  | { kind: "builtin" }
  | { kind: "plugin"; name: string }
  | { kind: "mcp" }
  | { kind: "skill" };

export function sourceOf(command: SlashCommand): Source {
  if (command.builtin) return { kind: "builtin" };
  if (command.name.endsWith("(MCP)")) return { kind: "mcp" };
  const colon = command.name.indexOf(":");
  if (colon > 0) return { kind: "plugin", name: command.name.slice(0, colon) };
  return { kind: "skill" };
}

/**
 * The commands that run on a later word of a message (ADR 0052): skills, the person's own and
 * plugins', not Claude Code's built-in commands, which neither stack nor run after text, and not
 * MCP prompts.
 */
export function skillsOf(commands: readonly SlashCommand[]): SlashCommand[] {
  return commands.filter((command) => {
    const kind = sourceOf(command).kind;
    return kind === "skill" || kind === "plugin";
  });
}

/**
 * The slash commands Arden Code runs itself and lists after Claude Code's: Claude Code runs them
 * only in its own terminal and does not report them, so typed here they would do nothing (#214).
 * Each does what Arden Code already has for it, in its own way. Only what does something here is
 * listed (ADR 0072).
 */
export const d7CodeSlashCommands = [
  "plan",
  "plugin",
  "resume",
  "status",
  "keybindings",
  "theme",
  "help",
  "copy",
  "export",
  "release-notes",
  "upgrade",
  "diff",
  "rewind",
  "restart",
  "privacy-settings",
  "rate-limit-options",
  "artifacts",
  "add-dir",
  "cd",
  "btw",
  "branch",
  "fork",
  "subtask",
  "tasks",
  "workflows",
  "memory",
  "permissions",
  "hooks",
  "skills",
  "skill-doctor",
] as const;

/**
 * The other names of Arden Code's own commands, as Claude Code gives them (ADR 0071, ADR 0072,
 * ADR 0077).
 */
const d7CodeAliases: Partial<Record<D7CodeSlashCommand, string[]>> = {
  rewind: ["checkpoint", "undo"],
  restart: ["update"],
  tasks: ["bashes"],
};

export type D7CodeSlashCommand = (typeof d7CodeSlashCommands)[number];

/**
 * Arden Code's own commands that need what follows them, so that Enter fills them in rather than
 * sending them alone (ADR 0077).
 */
const d7CodeArgumentCommands = ["subtask"] as const satisfies readonly D7CodeSlashCommand[];

export type D7CodeArgumentCommand = (typeof d7CodeArgumentCommands)[number];

function takesArgument(name: D7CodeSlashCommand): name is D7CodeArgumentCommand {
  return (d7CodeArgumentCommands as readonly string[]).includes(name);
}

/**
 * What Claude is told for `/subtask {task}`, while the session shows it as typed: Claude Code
 * starts a forked subagent only from its own terminal, so Claude is asked to start one (ADR 0077).
 */
export function subtaskInstruction(task: string): string {
  return `Start a forked subagent in the background (the Agent tool with \`subagent_type: "fork"\` and \`run_in_background: true\`) to do this task, and don't wait for it: ${task}`;
}

/**
 * What a notice says after "run it in a terminal": nothing more, that Arden Code's sessions use
 * the settings it saves, or that it reports the terminal's own session (ADR 0072). Signing in and
 * out has a notice of its own (ADR 0039).
 */
export type TerminalEnding = "signIn" | "settings" | "report" | "none";

/**
 * The slash commands Claude Code runs only in its own terminal that Arden Code answers, when typed
 * in full, with a notice to run them in `claude` in a terminal. They are not listed (ADR 0072).
 */
export const terminalSlashCommands = {
  login: "signIn",
  logout: "signIn",
  sandbox: "settings",
  advisor: "settings",
  chrome: "settings",
  "setup-bedrock": "settings",
  "setup-vertex": "settings",
  import: "settings",
  feedback: "report",
  bug: "report",
  teleport: "none",
  "autofix-pr": "none",
  "web-setup": "none",
  "install-github-app": "none",
  "install-slack-app": "none",
  "remote-env": "none",
} as const satisfies Record<string, TerminalEnding>;

export type TerminalSlashCommand = keyof typeof terminalSlashCommands;

/** The other names of those commands, as Claude Code gives them. */
const terminalAliases: Record<string, TerminalSlashCommand> = { tp: "teleport" };

/** Whether a command is one that Arden Code answers by saying to run it in a terminal. */
export function isTerminalSlashCommand(kind: string): kind is TerminalSlashCommand {
  return Object.hasOwn(terminalSlashCommands, kind);
}

/** What Arden Code runs itself instead of sending it to Claude Code (ADR 0042, #214, ADR 0072). */
export interface HandledSlashCommand {
  kind: "model" | "effort" | "rename" | "clear" | D7CodeSlashCommand | TerminalSlashCommand;
  argument: string;
}

/** The names Arden Code runs itself, by what is typed: a map, so no name every object has is one. */
const local = new Map<string, HandledSlashCommand["kind"]>([
  ["model", "model"],
  ["effort", "effort"],
  ["rename", "rename"],
  ["clear", "clear"],
  ["reset", "clear"],
  ["new", "clear"],
  ...d7CodeSlashCommands.map((name) => [name, name] as const),
  ...d7CodeSlashCommands.flatMap((name) =>
    (d7CodeAliases[name] ?? []).map((alias) => [alias, name] as const),
  ),
  ...Object.keys(terminalSlashCommands)
    .filter((name) => isTerminalSlashCommand(name))
    .map((name) => [name, name] as const),
  ...Object.entries(terminalAliases),
]);

/**
 * Claude Code's commands, then the ones Arden Code runs itself that it does not list already, with
 * the descriptions `describe` gives them, and for those that need what follows them, the hint
 * `hint` gives.
 */
export function withD7CodeSlashCommands(
  commands: readonly SlashCommand[],
  describe: (name: D7CodeSlashCommand) => string,
  hint: (name: D7CodeArgumentCommand) => string,
): SlashCommand[] {
  const listed = new Set(commands.flatMap((command) => [command.name, ...command.aliases]));
  const own = d7CodeSlashCommands
    .filter((name) => !listed.has(name))
    .map((name) => ({
      name,
      description: describe(name),
      // What follows /plan and /copy is optional, so the command alone is sent with Enter.
      argumentHint: takesArgument(name) ? hint(name) : "",
      aliases: d7CodeAliases[name] ?? [],
      builtin: true,
    }));
  return [...commands, ...own];
}

/** Whether a message is a side question, which is asked even while a reply runs (ADR 0075). */
export function isSideQuestion(text: string): boolean {
  return parseHandledSlashCommand(text)?.kind === "btw";
}

/** The command a message is, when Arden Code runs it itself. */
export function parseHandledSlashCommand(text: string): HandledSlashCommand | null {
  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  const kind = match?.[1] ? local.get(match[1].toLowerCase()) : undefined;
  if (!kind) return null;
  // Only what is typed after the name, the line ends of a multi-line message included, is kept.
  return { kind, argument: (match?.[2] ?? "").trim() };
}

/** The families Claude Code takes by alias, before it has listed its models. */
const families = new Set(["fable", "opus", "sonnet", "haiku"]);

/**
 * The model a `/model` argument means: a value, a display name or a full id that Claude Code lists,
 * or Default. Nothing for what Claude Code does not list, since the model is never typed text
 * (ADR 0042).
 */
export function resolveModel(catalog: Catalog, argument: string): { model: Model | null } | null {
  const wanted = argument.trim().toLowerCase();
  if (wanted === "") return null;
  if (wanted === "default") return { model: null };
  const rows = catalog.models.filter((row) => row.value !== "default");
  if (rows.length === 0) {
    return families.has(wanted) ? { model: wanted } : null;
  }
  const found =
    rows.find((row) => row.value.toLowerCase() === wanted) ??
    rows.find((row) => row.displayName.toLowerCase() === wanted) ??
    rows.find((row) => row.resolvedModel?.toLowerCase() === wanted);
  return found ? { model: found.value } : null;
}

/** Claude Code's words for each effort: a map, so no name every object has is one. */
const efforts = new Map<string, Effort | null>([
  ["low", "low"],
  ["medium", "medium"],
  ["high", "high"],
  ["xhigh", "extraHigh"],
  ["max", "max"],
  ["auto", null],
  ["default", null],
]);

/** The effort a `/effort` argument means, by Claude Code's words, `auto` meaning its own setting. */
export function resolveEffort(argument: string): { effort: Effort | null } | null {
  const effort = efforts.get(argument.trim().toLowerCase());
  return effort === undefined ? null : { effort };
}
