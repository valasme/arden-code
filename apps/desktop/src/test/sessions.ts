import type { Channel, InvokeArgs } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { z } from "zod";

import type {
  AgentKind,
  AppError,
  AvailablePlugin,
  BackgroundWork,
  Catalog,
  Changes,
  CornerRadius,
  Detection,
  ErrorCode,
  FileMatch,
  InstalledPlugin,
  Marketplace,
  Hooks,
  Memory,
  NewSession,
  PermissionMode,
  PermissionRules,
  PluginChange,
  Project,
  ReduceMotion,
  RowDetail,
  RewindPreview,
  RuleAdded,
  Session,
  SessionList,
  SessionOpen,
  SessionSummary,
  SideAnswerEvent,
  Skills,
  Theme,
  TranscriptView,
  Turn,
  TurnEvent,
  UsageLimits,
} from "@/ipc/bindings";
import { NAME_LENGTH, TURN_PAGE } from "@/ipc/bindings";

import { applyTurnEvent } from "@/features/sessions/turnEvents";

import { settingsWith } from "./settings";

/** The Playground, as Rust describes it. */
export const playground = {
  id: "playground",
  kind: "playground",
  name: "Playground",
  path: String.raw`C:\Users\Ada\AppData\Local\io.github.valasme.arden\playground`,
  trusted: true,
} as const;

/**
 * Commands the page may call that no test here is about, answered with nothing. Any other command
 * the stand-in does not know fails, and fails the test (see `takeUnexpectedCommands`).
 */
const infrastructure = new Set<string>([
  // What the window shell asks when it comes up: notices, preferences, updates, crashes.
  "get_system_preferences",
  "get_update_status",
  "pending_crashes",
  "take_reset_notice",
  "take_web_engine_notice",
  // The window's own buttons.
  "plugin:window|is_maximized",
  "set_maximize_button",
  // Claude Code's usage limits, asked for after a reply (ADR 0062).
  "refresh_usage_limits",
  // The UI's lines in Rust's log.
  "log_from_ui",
]);

/** The commands called since the last look that the stand-in does not know. */
let unexpected: string[] = [];

/**
 * The commands the page called that the stand-in does not know, since the last call; the test
 * setup fails every test that leaves one. A page often swallows a failed command, so its error
 * alone would go unseen.
 */
export function takeUnexpectedCommands(): string[] {
  const taken = unexpected;
  unexpected = [];
  return taken;
}

/** What a command that fails throws, as it reaches the UI through the isolation frame. */
function failure(code: ErrorCode, details: string | null = null): string {
  const error: AppError = { code, messageKey: `errors.${code}`, details };
  return JSON.stringify(error);
}

/** The session as the sidebar lists it, as Rust does: its model, and how many turns it has. */
function summaryOf(session: Session): SessionSummary {
  const { id, projectId, agent, title, createdAt, updatedAt, pinned, archivedAt, linkedFrom } =
    session;
  return {
    id,
    projectId,
    agent,
    title,
    createdAt,
    updatedAt,
    pinned,
    archivedAt,
    linkedFrom,
    model: session.model ?? null,
    turns: session.turns.length,
  };
}

/**
 * A session as Rust keeps it: made at the given time, with no turns, in the Playground with the Demo
 * agent unless said.
 */
export function sessionNamed(
  id: string,
  title: string | null,
  projectId: string = playground.id,
  agent: AgentKind = "demo",
): Session {
  return {
    id,
    projectId,
    agent,
    title,
    createdAt: "2026-09-30T14:05:09Z",
    updatedAt: "2026-09-30T14:05:09Z",
    pinned: false,
    archivedAt: null,
    linkedFrom: null,
    permissionMode: "manual",
    turns: [],
  };
}

/** When the stand-in archives a session. */
export const archivedAt = "2026-10-02T09:30:00Z";

/** A folder opened as a project. */
export function folderProject(id: string, name: string, trusted = false): Project {
  return { id, kind: "folder", name, path: `C:\\Work\\${name}`, trusted };
}

interface Options {
  regionalFormat?: "system" | "english";
  /** The regional format chosen in Windows, as Rust reads it. The browser's own when not given. */
  windowsLocale?: string;
  /** Events sent before the answer to send_message, as a fast reply can. */
  emitBeforeAnswering?: TurnEvent[];
  /**
   * Holds the answers to `get_session` until `answerSessionReads`, as a busy machine can: each
   * answer is the session as it was when it was asked for.
   */
  holdSessionReads?: boolean;
  failCreate?: boolean;
  /** What went wrong with the sessions file when Rust started. */
  sessionsNotice?: AppError | null;
  /** What went wrong with the settings file when Rust started. */
  settingsNotice?: AppError | null;
  /** The session waiting for the page when it comes up, as one restored or opened from the terminal. */
  pendingOpen?: SessionOpen | null;
  /** The sessions Rust has when the page comes up, the oldest first. */
  sessions?: Session[];
  /** Commands that fail, each with the code it fails with. */
  failing?: Partial<Record<string, ErrorCode>>;
  /** What commands answer that this stand-in is not about, for a test that opens another page. */
  others?: Readonly<Record<string, unknown>>;
  /**
   * Commands whose answers wait, as a busy machine's can, until `release` gives them or fails
   * them. `hold` holds another from then on.
   */
  holding?: string[];
  /** Folders opened as projects, after the Playground. */
  folders?: Project[];
  /**
   * What a new session starts with when no agent is asked for (ADR 0039, 0041 and 0044): the Demo
   * agent on its own model and effort, in Manual, unless said. Another agent asked for starts on
   * its own model and effort, in Manual.
   */
  newSession?: Partial<NewSession>;
  /** Whether Settings → Agents allows Bypass permissions (ADR 0044). */
  allowBypassPermissions?: boolean;
  /** The folder the person picks in the system's dialog, or null when they cancel. */
  pickedFolder?: Project | null;
  /**
   * What Claude Code says it can do (ADR 0042), in every project or in each. Nothing, until it has
   * been heard.
   */
  catalog?: Catalog | ((projectId: string) => Catalog);
  /** The usage limits Claude Code reports (ADR 0043). None, until it has been asked. */
  usageLimits?: UsageLimits;
  /** The default transcript view in the settings (ADR 0051). */
  transcriptView?: TranscriptView;
  /**
   * The Theme setting: the same as the system by default. The page puts it on the root element, and
   * `startSessionsRust` takes it off again as the test ends.
   */
  theme?: Theme;
  /** The Corner radius setting (#407): Default by default, and again as the test ends. */
  cornerRadius?: CornerRadius;
  /** The Reduce motion setting (ADR 0023). Same as the system by default. */
  reduceMotion?: ReduceMotion;
  /** How much a session's row in the sidebar shows (#239). Title only by default. */
  rowDetail?: RowDetail;
  /** Whether the status bar shows. It does by default. */
  showStatusBar?: boolean;
  /** The commands whose shortcuts the person changed (ADR 0102). None by default. */
  shortcuts?: Record<string, string[]>;
  /**
   * The Zoom setting, in percent: 100 by default. The page puts it on the root element, where it
   * stays after the test; `startSessionsRust` takes it off again as the test ends.
   */
  zoom?: number;
  /** The plugins Claude Code has installed (ADR 0053). None by default. */
  installedPlugins?: InstalledPlugin[];
  /** The plugins the person's marketplaces offer (ADR 0053). None by default. */
  pluginCatalog?: AvailablePlugin[];
  /** The marketplaces the person has added (ADR 0053). None by default. */
  marketplaces?: Marketplace[];
  /** What a plugin change answers: Claude Code's message, or the error it fails with. */
  pluginChange?: (
    command: string,
    payload: unknown,
  ) => PluginChange | AppError | Promise<PluginChange>;
  /** The files Rust matches in a project for what was typed after `@` (ADR 0052). None by default. */
  files?: (projectId: string, query: string) => FileMatch[] | Promise<FileMatch[]>;
  /**
   * What Git says changed in a trusted project (ADR 0070): not a repository by default. An
   * untrusted project is not read, as in Rust.
   */
  changes?: (projectId: string) => Changes | Promise<Changes>;
  /**
   * What a dry run of a rewind says (ADR 0071): by default the message's turn and every later one
   * go, and Claude edited no file since.
   */
  rewindPreview?: (session: Session, turnId: string) => RewindPreview | Promise<RewindPreview>;
  /**
   * The project each path typed after `/add-dir` or `/cd` is (ADR 0074). Any other path is not
   * found.
   */
  typedFolders?: Record<string, Project>;
  /** The added folders that are not there now (ADR 0074). */
  missingFolders?: string[];
  /** Each session's background work, as Rust last heard it (ADR 0077). None by default. */
  backgroundWork?: Record<string, BackgroundWork>;
  /**
   * The memory files of each project, as Rust reads them for the Claude Code page (ADR 0079). None
   * by default.
   */
  memory?: (projectId: string) => Memory | Promise<Memory>;
  /** The hooks of each project, as Rust reads them for the Claude Code page (ADR 0079). None by default. */
  hooks?: (projectId: string) => Hooks | Promise<Hooks>;
  /**
   * The permission rules of each project, as Rust reads them for the Claude Code page (ADR 0079).
   * None by default.
   */
  permissionRules?: (projectId: string) => PermissionRules | Promise<PermissionRules>;
  /** What Rust answers to Add rule (ADR 0079): added, by default. */
  ruleAdded?: (payload: unknown) => RuleAdded;
  /** The skills of each project, as Rust reads them for the Claude Code page (ADR 0079). None by default. */
  skills?: (projectId: string) => Skills | Promise<Skills>;
  /** Which agent programs Rust found. None by default: Rust hasn't looked, so none is missing. */
  detections?: Detection[];
}

/** Refuses a change of a session's folders while a reply runs, as Rust does (#298). */
function refuseWhileReplying(session: Session) {
  if (session.turns.at(-1)?.status === "running") throw failure("ARD-AGT-042");
}

/**
 * Rust as a test double for the session commands: the sessions in memory, listed as the sidebar
 * lists them, and a way to stream a reply by hand.
 */
export function startSessionsRust({
  emitBeforeAnswering = [],
  holdSessionReads = false,
  failCreate = false,
  regionalFormat = "system",
  windowsLocale,
  sessionsNotice = null,
  settingsNotice = null,
  pendingOpen = null,
  sessions: kept = [],
  failing = {},
  others = {},
  holding: heldCommands = [],
  folders: opened = [],
  newSession: inherited = {},
  allowBypassPermissions = false,
  catalog = { commands: [], models: [], terminalCommands: [] },
  pickedFolder = null,
  usageLimits = { report: "unknown", windows: [] },
  transcriptView = "normal",
  theme = "system",
  cornerRadius = "default",
  reduceMotion = "system",
  zoom = 100,
  rowDetail = "title",
  showStatusBar = true,
  shortcuts = {},
  installedPlugins = [],
  pluginCatalog = [],
  marketplaces = [],
  pluginChange = () => ({ message: "Done.", sessionsWaiting: false, shownCommand: null }),
  files = () => [],
  changes = () => ({ state: "notARepository" }),
  rewindPreview = (session, turnId) => ({
    turnIds: session.turns
      .slice(session.turns.findIndex((turn) => turn.id === turnId))
      .map((turn) => turn.id),
    turnsRefusal: null,
    files: { kind: "rewindable", files: [], insertions: 0, deletions: 0 },
  }),
  typedFolders = {},
  missingFolders = [],
  backgroundWork: initialWork = {},
  memory = () => ({ files: [], counted: false, autoMemoryFolder: null, agentsMd: false }),
  hooks = () => ({ hooks: [], broken: [], pluginsListed: true, stops: [] }),
  permissionRules = () => ({ rules: [], broken: [] }),
  ruleAdded = () => ({ kind: "added" }),
  skills = () => ({ skills: [], listing: null, broken: [] }),
  detections,
}: Options = {}) {
  const folders: Project[] = structuredClone(opened);
  let missing = [...missingFolders];
  const backgroundWork = new Map(Object.entries(structuredClone(initialWork)));
  /**
   * What each session's Claude Code was started with, as Rust's driver keeps it: a message with
   * another model or effort, or Bypass permissions in one not started for it, starts it again
   * (ADR 0041, ADR 0044), and stops its background work (ADR 0077).
   */
  const startedWith = new Map<
    string,
    { model: string | null; effort: string | null; bypass: boolean }
  >();
  const startClaudeCode = (session: Session) => {
    startedWith.set(session.id, {
      model: session.model ?? null,
      effort: session.effort ?? null,
      bypass: allowBypassPermissions,
    });
  };
  // The background work given runs in a Claude Code started with the session as it is.
  for (const id of backgroundWork.keys()) {
    const session = kept.find((candidate) => candidate.id === id);
    if (session) startClaudeCode(session);
  }
  const newSession: NewSession = {
    agent: "demo",
    model: null,
    effort: null,
    permissionMode: "manual",
    ...inherited,
  };
  Object.assign(globalThis, { isTauri: true });
  mockWindows("main");
  if (zoom !== 100) {
    // The page leaves the zoom on the root element: the next test starts at 100% again.
    onTestFinished(() => {
      document.documentElement.style.removeProperty("--zoom");
    });
  }
  if (cornerRadius !== "default") {
    onTestFinished(() => {
      delete document.documentElement.dataset.cornerRadius;
    });
  }
  if (theme !== "system") {
    const root = document.documentElement;
    const before = root.className;
    onTestFinished(() => {
      root.className = before;
    });
  }
  const sessions: Session[] = structuredClone(kept);
  const calls: { command: string; payload: unknown }[] = [];
  let made = sessions.length;
  let notice = sessionsNotice;
  let settingsNoticeLeft = settingsNotice;
  /** The session waiting for the page, as Rust keeps it until the page takes it. */
  let waitingToOpen = pendingOpen;
  /**
   * Where each session's reply streams: the channel of the latest message in each session, which
   * Rust can still use once the reply has ended, to say how full the context window is.
   */
  const replies = new Map<string, Channel<TurnEvent>>();
  /** Where the side question being answered streams (ADR 0075). */
  let sideChannel: Channel<SideAnswerEvent> | undefined;
  /** The number Rust gave the latest side question, from 1. */
  let sidesAsked = 0;
  /** The answers to `get_session` that are held, each waiting to be given. */
  let heldReads: (() => void)[] = [];

  const find = (id: string) => {
    const found = sessions.find((session) => session.id === id);
    if (!found) throw failure("ARD-AGT-001");
    return found;
  };
  // The pinned sessions, in the order they were pinned, and the archived ones, the last first.
  const pins: string[] = sessions.filter((session) => session.pinned).map(({ id }) => id);
  // Where in Pinned each session archiving unpinned was, for Undo (ADR 0094).
  const archivedPins = new Map<string, number>();
  // As Rust lists them: by when each was archived, whatever the order they were given in.
  const archives: string[] = sessions
    .filter((session) => session.archivedAt !== null)
    .toSorted((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""))
    .map(({ id }) => id);
  const list = (): SessionList => {
    const newestFirst = sessions
      .toReversed()
      .filter((session) => !session.pinned && session.archivedAt === null);
    return {
      archived: archives.map((id) => summaryOf(find(id))),
      pinned: pins.map((id) => summaryOf(find(id))),
      projects: [playground, ...folders].map((project) => ({
        project,
        sessions: newestFirst.filter((session) => session.projectId === project.id).map(summaryOf),
      })),
    };
  };
  const withId = z.object({ id: z.string() });
  /** The session a message was sent in, when it was sent in only one. */
  const onlyReply = (): string => {
    const [only, ...more] = replies.keys();
    if (only === undefined) throw new Error("no message was sent yet");
    if (more.length > 0) {
      throw new Error(
        `messages were sent in ${replies.size} sessions: say which session the event is for`,
      );
    }
    return only;
  };

  /** The commands whose answers wait (`holding`), and the answers waiting, each to be given. */
  const holding = new Set(heldCommands);
  let held: { command: string; give: (failWith?: ErrorCode) => void }[] = [];
  const holdable =
    (answer: (command: string, payload?: InvokeArgs) => unknown) =>
    (command: string, payload?: InvokeArgs) => {
      if (!holding.has(command)) return answer(command, payload);
      return new Promise((resolve, reject) => {
        held.push({
          command,
          give: (failWith) => {
            if (failWith) {
              calls.push({ command, payload });
              reject(failure(failWith));
              return;
            }
            try {
              resolve(answer(command, payload));
            } catch (error) {
              reject(error);
            }
          },
        });
      });
    };

  mockIPC(
    holdable((command, payload) => {
      calls.push({ command, payload });
      const fails = failing[command];
      if (fails) throw failure(fails);
      switch (command) {
        case "app_info": {
          return { name: "Arden Code", version: "0.1.0" };
        }
        case "get_system_preferences": {
          return windowsLocale === undefined
            ? null
            : { textScalePercent: 100, locale: windowsLocale, numberLocale: windowsLocale };
        }
        case "get_settings": {
          return settingsWith({
            general: { regionalFormat },
            appearance: {
              theme,
              cornerRadius,
              transcriptView,
              reduceMotion,
              rowDetail,
              showStatusBar,
              zoom,
            },
            agents: { allowBypassPermissions },
            keyboard: { shortcuts },
          });
        }
        case "list_sessions": {
          return list();
        }
        case "take_sessions_notice": {
          const taken = notice;
          notice = null;
          return taken;
        }
        case "take_settings_notice": {
          const taken = settingsNoticeLeft;
          settingsNoticeLeft = null;
          return taken;
        }
        case "take_pending_open": {
          const taken = waitingToOpen;
          waitingToOpen = null;
          return taken;
        }
        case "new_session": {
          const { agent } = z
            .object({ agent: z.enum(["demo", "claude"]).nullable().optional() })
            .parse(payload ?? {});
          if (!agent || agent === newSession.agent) return newSession;
          return { agent, model: null, effort: null, permissionMode: "manual" };
        }
        case "create_session": {
          if (failCreate) throw failure("ARD-AGT-001");
          const { projectId, start } = z
            .object({
              projectId: z.string().nullable().optional(),
              start: z
                .object({
                  agent: z.enum(["demo", "claude"]),
                  model: z.string().nullable(),
                  effort: z.enum(["low", "medium", "high", "extraHigh", "max"]).nullable(),
                  permissionMode: z.enum([
                    "manual",
                    "acceptEdits",
                    "plan",
                    "auto",
                    "bypassPermissions",
                  ]),
                })
                .nullable()
                .optional(),
            })
            .parse(payload ?? {});
          const project = projectId ?? playground.id;
          if (project !== playground.id && !folders.some((folder) => folder.id === project)) {
            throw failure("ARD-AGT-001");
          }
          const { agent, model, effort, permissionMode } = start ?? newSession;
          if (permissionMode === "bypassPermissions" && !allowBypassPermissions) {
            throw failure("ARD-AGT-019");
          }
          made += 1;
          const session = {
            ...sessionNamed(`session-${made}`, null, project, agent),
            model,
            effort,
            permissionMode,
          };
          sessions.push(session);
          // All of it, so the page opens it with nothing left to read (#413).
          return { ...structuredClone(session), earlierTurns: 0 };
        }
        case "create_linked_session": {
          const { fromId } = z.object({ fromId: z.string() }).parse(payload);
          const original = find(fromId);
          made += 1;
          // As Rust passes them on: Bypass permissions is never passed on (ADR 0044).
          const session: Session = {
            ...sessionNamed(`session-${made}`, null, original.projectId, original.agent),
            model: original.model ?? null,
            effort: original.effort ?? null,
            permissionMode:
              original.permissionMode === "bypassPermissions"
                ? "manual"
                : (original.permissionMode ?? "manual"),
            addedFolders: [...(original.addedFolders ?? [])],
            linkedFrom: fromId,
          };
          sessions.push(session);
          return summaryOf(session);
        }
        case "copy_session": {
          const { fromId, name } = z
            .object({ fromId: z.string(), name: z.string().nullable() })
            .parse(payload);
          const original = find(fromId);
          // Rust takes a copy's name as a rename does: trimmed, 1 to NAME_LENGTH characters.
          const given = name?.trim();
          if (given !== undefined && (given === "" || Array.from(given).length > NAME_LENGTH)) {
            throw failure("ARD-AGT-006");
          }
          // Rust copies Claude's conversation, which a finished reply has started (ADR 0076).
          if (
            original.agent !== "claude" ||
            !original.turns.some((turn) => turn.status === "done")
          ) {
            throw failure("ARD-AGT-034");
          }
          made += 1;
          const id = `session-${made}`;
          const session: Session = {
            ...structuredClone(original),
            id,
            title: given ?? original.title,
            pinned: false,
            archivedAt: null,
            linkedFrom: fromId,
            turns: original.turns.map((turn, at) =>
              Object.assign(structuredClone(turn), { id: `${id}-turn-${at + 1}` }),
            ),
          };
          sessions.push(session);
          return summaryOf(session);
        }
        case "get_session": {
          // A copy, as the one that crosses the IPC boundary is, with its latest turns and how
          // many came before them, as Rust sends a long session by page (ADR 0101).
          const { id, turns } = z.object({ id: z.string(), turns: z.number() }).parse(payload);
          const whole = structuredClone(find(id));
          const from = Math.max(0, whole.turns.length - Math.max(turns, TURN_PAGE));
          const read = { ...whole, turns: whole.turns.slice(from), earlierTurns: from };
          if (!holdSessionReads) return read;
          return new Promise<Session>((resolve) => {
            heldReads.push(() => {
              resolve(read);
            });
          });
        }
        case "save_unreadable_turn": {
          return String.raw`C:\Reports\arden-code-turn.json`;
        }
        case "earlier_turns": {
          const { sessionId, before } = z
            .object({ sessionId: z.string(), before: z.string() })
            .parse(payload);
          const { turns } = find(sessionId);
          const end = turns.findIndex((turn) => turn.id === before);
          if (end < 0) return { turns: [], earlier: 0 };
          const from = Math.max(0, end - TURN_PAGE);
          return { turns: structuredClone(turns.slice(from, end)), earlier: from };
        }
        case "remember_open_session": {
          find(withId.parse(payload).id);
          return null;
        }
        case "claude_catalog": {
          const { projectId } = z.object({ projectId: z.string() }).parse(payload);
          return structuredClone(typeof catalog === "function" ? catalog(projectId) : catalog);
        }
        case "usage_limits": {
          return structuredClone(usageLimits);
        }
        case "set_session_permission_mode": {
          const { id, mode } = z
            .object({
              id: z.string(),
              mode: z.enum(["manual", "acceptEdits", "plan", "auto", "bypassPermissions"]),
            })
            .parse(payload);
          const session = find(id);
          if (session.archivedAt !== null) throw failure("ARD-AGT-005");
          if (mode === "bypassPermissions" && !allowBypassPermissions) {
            throw failure("ARD-AGT-019");
          }
          // Unlike the model, it changes while a reply runs (ADR 0044).
          session.permissionMode = mode;
          return null;
        }
        case "set_session_effort": {
          const { id, effort } = z
            .object({
              id: z.string(),
              effort: z.enum(["low", "medium", "high", "extraHigh", "max"]).nullable(),
            })
            .parse(payload);
          const session = find(id);
          if (session.archivedAt !== null) throw failure("ARD-AGT-005");
          if (session.turns.some((turn) => turn.status === "running")) throw failure("ARD-AGT-002");
          session.effort = effort;
          return null;
        }
        case "set_session_model": {
          const { id, model } = z
            .object({
              id: z.string(),
              model: z.string().nullable(),
            })
            .parse(payload);
          const session = find(id);
          if (session.archivedAt !== null) throw failure("ARD-AGT-005");
          if (session.turns.some((turn) => turn.status === "running")) throw failure("ARD-AGT-002");
          session.model = model;
          return null;
        }
        case "set_session_agent": {
          const { id, agent } = z
            .object({ id: z.string(), agent: z.enum(["demo", "claude"]) })
            .parse(payload);
          const session = find(id);
          if (session.archivedAt !== null) throw failure("ARD-AGT-005");
          if (session.turns.length > 0) throw failure("ARD-AGT-014");
          session.agent = agent;
          return null;
        }
        case "rename_session": {
          const { id, name } = z.object({ id: z.string(), name: z.string() }).parse(payload);
          const trimmed = name.trim();
          if (trimmed === "" || Array.from(trimmed).length > NAME_LENGTH) {
            throw failure("ARD-AGT-006");
          }
          if (find(id).archivedAt !== null) throw failure("ARD-AGT-005");
          find(id).title = trimmed;
          return null;
        }
        case "set_session_pinned": {
          const { id, pinned } = z.object({ id: z.string(), pinned: z.boolean() }).parse(payload);
          const session = find(id);
          if (pinned && session.archivedAt !== null) throw failure("ARD-AGT-005");
          if (pinned && !session.pinned) pins.push(id);
          if (!pinned && session.pinned) pins.splice(pins.indexOf(id), 1);
          session.pinned = pinned;
          return null;
        }
        case "set_session_archived": {
          const { id, archived } = z
            .object({ id: z.string(), archived: z.boolean() })
            .parse(payload);
          const session = find(id);
          if (archived && session.archivedAt === null) {
            archives.unshift(id);
            if (session.pinned) {
              archivedPins.set(id, pins.indexOf(id));
              pins.splice(pins.indexOf(id), 1);
            }
            session.pinned = false;
            session.archivedAt = archivedAt;
          }
          if (!archived && session.archivedAt !== null) {
            archives.splice(archives.indexOf(id), 1);
            session.archivedAt = null;
            archivedPins.delete(id);
          }
          return null;
        }
        case "undo_archive_session": {
          const { id } = withId.parse(payload);
          const session = find(id);
          if (session.archivedAt !== null) {
            archives.splice(archives.indexOf(id), 1);
            session.archivedAt = null;
            const place = archivedPins.get(id);
            archivedPins.delete(id);
            if (place !== undefined) {
              pins.splice(place, 0, id);
              session.pinned = true;
            }
          }
          return null;
        }
        case "delete_session": {
          const { id } = withId.parse(payload);
          sessions.splice(sessions.indexOf(find(id)), 1);
          if (pins.includes(id)) pins.splice(pins.indexOf(id), 1);
          if (archives.includes(id)) archives.splice(archives.indexOf(id), 1);
          for (const other of sessions) if (other.linkedFrom === id) other.linkedFrom = null;
          return null;
        }
        case "set_session_project": {
          const { id, projectId } = z
            .object({ id: z.string(), projectId: z.string() })
            .parse(payload);
          const session = find(id);
          if (session.turns.length > 0) throw failure("ARD-AGT-014");
          session.projectId = projectId;
          return null;
        }
        case "pick_folder": {
          if (pickedFolder === null) return null;
          // A copy, so trusting it changes nothing the test holds.
          const known = folders.find((folder) => folder.id === pickedFolder.id);
          if (known) return structuredClone(known);
          folders.push(structuredClone(pickedFolder));
          return structuredClone(pickedFolder);
        }
        case "remove_project": {
          const { projectId } = z.object({ projectId: z.string() }).parse(payload);
          if (projectId === playground.id) throw failure("ARD-AGT-017");
          const project = folders.find((candidate) => candidate.id === projectId);
          if (!project) throw failure("ARD-AGT-001");
          folders.splice(folders.indexOf(project), 1);
          const removed = sessions.filter((session) => session.projectId === projectId);
          for (const gone of removed) {
            sessions.splice(sessions.indexOf(gone), 1);
            if (pins.includes(gone.id)) pins.splice(pins.indexOf(gone.id), 1);
            if (archives.includes(gone.id)) archives.splice(archives.indexOf(gone.id), 1);
          }
          // Rust drops the links to the removed sessions.
          for (const other of sessions) {
            if (removed.some((gone) => gone.id === other.linkedFrom)) other.linkedFrom = null;
          }
          return null;
        }
        case "resolve_folder": {
          const { typed } = z.object({ projectId: z.string(), typed: z.string() }).parse(payload);
          const project = typedFolders[typed];
          if (!project) throw failure("ARD-AGT-031");
          const known = folders.find((folder) => folder.path === project.path);
          if (known) return structuredClone(known);
          folders.push(structuredClone(project));
          return structuredClone(project);
        }
        case "add_folder": {
          const { sessionId, projectId } = z
            .object({ sessionId: z.string(), projectId: z.string() })
            .parse(payload);
          const session = find(sessionId);
          const project = folders.find((folder) => folder.id === projectId);
          if (!project) throw failure("ARD-AGT-001");
          if (!project.trusted) throw failure("ARD-AGT-016");
          refuseWhileReplying(session);
          const added = (session.addedFolders ??= []);
          if (session.projectId === project.id || added.includes(project.path)) return false;
          added.push(project.path);
          return true;
        }
        case "move_to_folder": {
          const { sessionId, projectId } = z
            .object({ sessionId: z.string(), projectId: z.string() })
            .parse(payload);
          const session = find(sessionId);
          const project =
            projectId === playground.id
              ? playground
              : folders.find((folder) => folder.id === projectId);
          if (!project) throw failure("ARD-AGT-001");
          if (!project.trusted) throw failure("ARD-AGT-016");
          refuseWhileReplying(session);
          if (session.projectId === projectId) return false;
          session.projectId = projectId;
          session.addedFolders = (session.addedFolders ?? []).filter(
            (path) => path !== project.path,
          );
          return true;
        }
        case "remove_folder": {
          const { sessionId, folder } = z
            .object({ sessionId: z.string(), folder: z.string() })
            .parse(payload);
          const session = find(sessionId);
          refuseWhileReplying(session);
          const added = session.addedFolders ?? [];
          if (!added.includes(folder)) return false;
          session.addedFolders = added.filter((path) => path !== folder);
          return true;
        }
        case "added_folders": {
          const { sessionId } = z.object({ sessionId: z.string() }).parse(payload);
          return (find(sessionId).addedFolders ?? []).map((path) => ({
            path,
            found: !missing.includes(path),
          }));
        }
        case "trust_project": {
          const { projectId } = z.object({ projectId: z.string() }).parse(payload);
          const project = folders.find((candidate) => candidate.id === projectId);
          if (project) project.trusted = true;
          else if (projectId !== playground.id) throw failure("ARD-AGT-001");
          return null;
        }
        case "answer_approval": {
          const { sessionId, itemId, answer } = z
            .object({
              sessionId: z.string(),
              itemId: z.string(),
              answer: z.enum(["allow", "alwaysAllow", "allowAndAddFolder", "deny"]),
            })
            .parse(payload);
          const session = find(sessionId);
          const waiting = session.turns
            .filter((turn) => turn.status === "running")
            .flatMap((turn) => turn.items)
            .find(
              (item) => item.type === "approval" && item.id === itemId && item.state === "waiting",
            );
          if (waiting?.type !== "approval") throw failure("ARD-AGT-015");
          if (answer === "allowAndAddFolder") {
            // As the store does: the folder is kept once it is a trusted project (ADR 0078).
            const project = folders.find((folder) => folder.path === waiting.folder);
            if (!project?.trusted) throw failure("ARD-AGT-016");
            const added = (session.addedFolders ??= []);
            if (!added.includes(project.path)) added.push(project.path);
          }
          return null;
        }
        case "answer_questions": {
          const { sessionId, itemId } = z
            .object({
              sessionId: z.string(),
              itemId: z.string(),
              answers: z.array(z.object({ question: z.string(), answer: z.string() })),
            })
            .parse(payload);
          const waits = find(sessionId).turns.some(
            (turn) =>
              turn.status === "running" &&
              turn.items.some(
                (item) =>
                  item.type === "questions" && item.id === itemId && item.state === "waiting",
              ),
          );
          if (!waits) throw failure("ARD-AGT-015");
          return null;
        }
        case "answer_plan": {
          const { sessionId, itemId } = z
            .object({
              sessionId: z.string(),
              itemId: z.string(),
              answer: z.enum(["startAcceptingEdits", "startAskingFirst", "keepPlanning"]),
              feedback: z.string().nullable(),
            })
            .parse(payload);
          const waits = find(sessionId).turns.some(
            (turn) =>
              turn.status === "running" &&
              turn.items.some(
                (item) => item.type === "plan" && item.id === itemId && item.state === "waiting",
              ),
          );
          if (!waits) throw failure("ARD-AGT-015");
          return null;
        }
        case "installed_plugins": {
          // Copies, so a test can change its own list, as a change in Claude Code does.
          return structuredClone(installedPlugins);
        }
        case "plugin_catalog": {
          return pluginCatalog;
        }
        case "marketplaces": {
          return structuredClone(marketplaces);
        }
        case "add_marketplace":
        case "change_marketplace":
        case "change_plugin":
        case "install_plugin": {
          const answer = pluginChange(command, payload);
          if ("code" in answer) throw failure(answer.code, answer.details);
          return answer;
        }
        case "memory_files": {
          return memory(z.object({ projectId: z.string() }).parse(payload).projectId);
        }
        case "claude_hooks": {
          return hooks(z.object({ projectId: z.string() }).parse(payload).projectId);
        }
        case "claude_permission_rules": {
          return permissionRules(z.object({ projectId: z.string() }).parse(payload).projectId);
        }
        case "add_claude_permission_rule": {
          return ruleAdded(payload);
        }
        case "claude_skills": {
          return skills(z.object({ projectId: z.string() }).parse(payload).projectId);
        }
        case "detect_agents": {
          return detections ?? null;
        }
        case "set_claude_skill_state":
        case "remove_claude_permission_rule":
        case "open_claude_settings_file":
        case "open_memory_file":
        case "open_auto_memory_folder": {
          return null;
        }
        case "find_files": {
          const { projectId, query } = z
            .object({ projectId: z.string(), query: z.string() })
            .parse(payload);
          return files(projectId, query);
        }
        case "project_changes": {
          const { projectId } = z.object({ projectId: z.string() }).parse(payload);
          const project = [playground, ...folders].find((candidate) => candidate.id === projectId);
          if (!project) throw failure("ARD-AGT-001");
          if (!project.trusted) return { state: "untrusted" } satisfies Changes;
          return changes(projectId);
        }
        case "preview_rewind":
        case "rewind_session": {
          const { sessionId, turnId, scope } = z
            .object({
              sessionId: z.string(),
              turnId: z.string(),
              scope: z.enum(["turnsAndFiles", "turnsOnly", "filesOnly"]).optional(),
            })
            .parse(payload);
          const session = find(sessionId);
          if (session.archivedAt !== null) throw failure("ARD-AGT-005");
          if (session.turns.some((turn) => turn.status === "running")) throw failure("ARD-AGT-026");
          const at = session.turns.findIndex((turn) => turn.id === turnId);
          const turn = session.turns[at];
          if (session.agent !== "claude" || !turn?.canRewind) throw failure("ARD-AGT-027");
          if (command === "preview_rewind") return rewindPreview(structuredClone(session), turnId);
          // The turns go, as in Rust; the files are Claude Code's.
          if (scope !== "filesOnly") session.turns.splice(at);
          return { prompt: turn.prompt };
        }
        case "ask_side_question": {
          const { sessionId, onEvent } = z
            .object({ sessionId: z.string(), onEvent: z.custom<Channel<SideAnswerEvent>>() })
            .parse(payload);
          const session = find(sessionId);
          // Rust asks about Claude's conversation, which a finished reply has started.
          if (session.agent !== "claude" || !session.turns.some((turn) => turn.status === "done")) {
            throw failure("ARD-AGT-033");
          }
          sideChannel = onEvent;
          sidesAsked += 1;
          return sidesAsked;
        }
        case "background_work": {
          const { sessionId } = z.object({ sessionId: z.string() }).parse(payload);
          find(sessionId);
          return backgroundWork.get(sessionId) ?? { running: [], finished: [] };
        }
        case "stop_background_task": {
          return null;
        }
        case "live_background_tasks": {
          const { sessionId, nextMessage } = z
            .object({ sessionId: z.string(), nextMessage: z.boolean() })
            .parse(payload);
          const session = find(sessionId);
          const live = backgroundWork.get(sessionId)?.running.length ?? 0;
          const started = startedWith.get(sessionId);
          if (!nextMessage || !started) return started ? live : 0;
          const startsAgain =
            started.model !== (session.model ?? null) ||
            started.effort !== (session.effort ?? null) ||
            (session.permissionMode === "bypassPermissions" && !started.bypass);
          return startsAgain ? live : 0;
        }
        case "send_message": {
          const { sessionId, text, onEvent } = z
            .object({
              sessionId: z.string(),
              text: z.string(),
              instruction: z.string().nullable(),
              onEvent: z.custom<Channel<TurnEvent>>(),
            })
            .parse(payload);
          const session = find(sessionId);
          if (session.archivedAt !== null) throw failure("ARD-AGT-005");
          replies.set(sessionId, onEvent);
          // A Claude Code with the session's choices answers it, started again if need be.
          startClaudeCode(session);
          session.title ??= text;
          session.turns.push({
            id: `turn-${session.turns.length + 1}`,
            prompt: text,
            origin: { kind: "message" },
            startedAt: "2026-09-30T14:05:10Z",
            status: "running",
            canRewind: false,
            items: [],
          });
          const answer = structuredClone(session);
          for (const event of emitBeforeAnswering) onEvent.onmessage(event);
          return answer;
        }
        // What the page asks Rust to do, which tests check through `calls`.
        case "change_setting":
        case "open_link":
        case "plugin:clipboard-manager|write_text":
        case "restart_agent":
        case "stop_reply":
        case "stop_side_question": {
          return null;
        }
        default: {
          if (infrastructure.has(command)) return null;
          if (command in others) return others[command];
          unexpected.push(command);
          throw new Error(`the stand-in for Rust's sessions has no answer for ${command}`);
        }
      }
    }),
    { shouldMockEvents: true },
  );
  return {
    calls,
    /**
     * Opens a folder as Rust does when the terminal command asks: makes a session for it, leaves it
     * waiting for the page, and tells the page one is waiting.
     */
    async requestSession(session: Session) {
      sessions.push(structuredClone(session));
      waitingToOpen = { origin: "folder", id: session.id };
      await emit("session-requested", null);
    },
    /** The calls of one command, with what each was given. */
    callsTo: (command: string) =>
      calls.filter((call) => call.command === command).map((call) => call.payload),
    sent: () => calls.filter((call) => call.command === "send_message"),
    /** Holds the answers to a command from now on, until `release` (`holding`). */
    hold(command: string) {
      holding.add(command);
    },
    /**
     * Gives the held answers to a command, or fails them with a code, and holds it no more. Calls
     * still on their way count in `calls` only once given.
     */
    release(command: string, failWith?: ErrorCode) {
      holding.delete(command);
      const giving = held.filter((answer) => answer.command === command);
      held = held.filter((answer) => answer.command !== command);
      for (const answer of giving) answer.give(failWith);
    },
    /** Holds the answers to `get_session` from now on, as the option of this name does. */
    holdSessionReads() {
      holdSessionReads = true;
    },
    /** Gives the answers to `get_session` that were held (`holdSessionReads`), and holds no more. */
    answerSessionReads() {
      holdSessionReads = false;
      for (const answer of heldReads) answer();
      heldReads = [];
    },
    stops: () => calls.filter((call) => call.command === "stop_reply"),
    /** Changes a session's permission mode as Rust does when Claude Code reports another. */
    followPermissionMode(id: string, mode: PermissionMode) {
      find(id).permissionMode = mode;
    },
    /** Takes an added folder away from a session without telling the page, as another window could. */
    dropFolderUntold(sessionId: string, folder: string) {
      const session = find(sessionId);
      session.addedFolders = (session.addedFolders ?? []).filter((path) => path !== folder);
    },
    /** Says which added folders are not there from now on, as when a drive is unplugged (ADR 0074). */
    loseFolders(paths: string[]) {
      missing = [...paths];
    },
    /** Names a session as Rust does when its agent names it from its first message (ADR 0050). */
    nameSession(id: string, title: string) {
      find(id).title = title;
    },
    /** Streams an event of the latest side question's answer, as Rust would (ADR 0075). */
    emitSide(event: SideAnswerEvent) {
      if (!sideChannel) throw new Error("no side question was asked yet");
      sideChannel.onmessage(event);
    },
    /**
     * Streams an event of a session's reply, as Rust would through its channel. The session may go
     * unsaid while messages were sent in only one.
     */
    emit(event: TurnEvent, sessionId?: string) {
      const id = sessionId ?? onlyReply();
      const channel = replies.get(id);
      if (!channel) throw new Error(`no message was sent in ${id}`);
      // Rust keeps the turn as it streams, so what the page asks for later agrees with it.
      const session = sessions.find((candidate) => candidate.id === id);
      if (session) Object.assign(session, applyTurnEvent(session, event));
      channel.onmessage(event);
    },
    /**
     * Starts a turn in a session as Rust does when its agent starts one by itself, as background
     * work finished (ADR 0077), and tells the page the turn, as Rust does (#334). Answers the
     * turn's id.
     */
    async startTurnByItself(sessionId: string, summaries: string[]): Promise<string> {
      const session = find(sessionId);
      const turn: Turn = {
        id: `turn-${session.turns.length + 1}`,
        prompt: "",
        origin: { kind: "backgroundWork", summaries },
        startedAt: "2026-09-30T14:06:00Z",
        status: "running",
        canRewind: false,
        items: [],
      };
      session.turns.push(turn);
      session.updatedAt = turn.startedAt;
      await emit("turn-started-by-itself", {
        sessionId,
        turn: structuredClone(turn),
        updatedAt: turn.startedAt,
      });
      return turn.id;
    },
    /** Changes a session's background work, and tells the page, as Rust does (ADR 0077). */
    async reportBackgroundWork(sessionId: string, work: BackgroundWork) {
      // It runs in a Claude Code, started with the session as it is unless one runs already.
      if (!startedWith.has(sessionId)) startClaudeCode(find(sessionId));
      backgroundWork.set(sessionId, structuredClone(work));
      await emit("background-work-changed", { sessionId, work });
    },
    /**
     * Changes a session's background work without telling the page, as when Rust's news of it is
     * still on its way: what Rust answers when asked differs from what the page last heard (#298).
     */
    startWorkUntold(sessionId: string, work: BackgroundWork) {
      if (!startedWith.has(sessionId)) startClaudeCode(find(sessionId));
      backgroundWork.set(sessionId, structuredClone(work));
    },
    /** Streams an event of a turn a session's agent started by itself, as Rust would. */
    async emitByItself(sessionId: string, event: TurnEvent) {
      const session = find(sessionId);
      Object.assign(session, applyTurnEvent(session, event));
      await emit("turn-changed-by-itself", { sessionId, event });
    },
  };
}
