import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { createContext, type ReactNode, useContext, useEffect, useMemo } from "react";

import { useChangeSetting, useSettings } from "@/features/settings/useSettings";
import { nextZoom } from "@/features/settings/zoom";
import { commands as ipc } from "@/ipc/bindings";
import { noSessions, sessionListQuery, sessionQuery } from "@/ipc/queries";
import { defaultSettings } from "@/ipc/defaults.gen";
import { reportFailure, showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";
import { findSession, focusedSessionId, nextSession } from "@/features/sessions/sessionList";
import {
  actionsFor,
  type SessionAction,
  useSessionActions,
} from "@/features/sessions/useSessionActions";
import { replyStateOf } from "@/features/sessions/replyState";
import { nextRowDetail } from "@/features/sessions/rowDetail";
import { foldersBlocked } from "@/features/sessions/SessionFolders";
import { nextPermissionMode } from "@/features/sessions/PermissionModeMenu";
import { useOpenFolder } from "@/features/sessions/useOpenFolder";
import { useStartSession } from "@/features/sessions/useStartSession";
import { moveToArea } from "./areas";
import { useNavigationHistory } from "@/lib/useNavigationHistory";
import { useLayoutStore } from "@/state/layout";
import { useRepliesStore } from "@/state/replies";
import { useOverlayStore } from "@/state/overlays";

import { onlyClosedATooltip } from "@/components/ui/tooltip";
import { logger } from "@/lib/logger";

import {
  commandDefinitions,
  definitionOf,
  effectiveShortcuts,
  unreadableShortcuts,
  type CommandDefinition,
  type CommandId,
} from "./registry";
import { commandForKey, parseShortcut } from "./shortcuts";
import { firstClaudeCodeTab } from "@/features/claudeCode/tabs";
import { firstPluginsTab } from "@/features/plugins/tabs";

/** A command as the app can use it: its definition, and whether it can run right now. */
export interface AvailableCommand extends CommandDefinition {
  enabled: boolean;
}

/**
 * The session a command for a session acts on: the one whose row has the focus, as a key does in
 * File Explorer, and otherwise the open session (ADR 0036). `fromRow` says it was the row.
 */
export interface SessionTarget {
  id: string | undefined;
  fromRow: boolean;
}

/** The session a command for a session would act on now. */
export function sessionTargetNow(openSession: string | undefined): SessionTarget {
  const focused = focusedSessionId();
  return { id: focused ?? openSession, fromRow: focused !== undefined };
}

interface Commands {
  /**
   * The commands as they applied when the provider last drew. Their names and shortcuts hold; their
   * `enabled` may be stale by the time a caller acts, since the session a command acts on can move
   * with the focus without a redraw. To act on what applies, ask `commandsFor(targetNow())` or call
   * `run`, which checks again.
   */
  commands: readonly AvailableCommand[];
  /**
   * The commands as they apply to a session target held from earlier, such as the one the command
   * palette opened with: it lists and runs its commands for that one target (#327).
   */
  commandsFor: (target: SessionTarget) => readonly AvailableCommand[];
  /** The session a command for a session would act on now. */
  targetNow: () => SessionTarget;
  /**
   * Runs a command, for `target` when given and otherwise for the session it would act on now.
   * Says whether it ran: a command that cannot run right now does nothing.
   */
  run: (id: CommandId, target?: SessionTarget) => boolean;
}

const CommandsContext = createContext<Commands | undefined>(undefined);

/** The commands, and a way to run one. Must be used inside `CommandsProvider`. */
export function useCommands(): Commands {
  const commands = useContext(CommandsContext);
  if (!commands) throw new Error("useCommands needs a CommandsProvider above it");
  return commands;
}

/** What a command does, given the session a command for a session acts on, and when it applies. */
interface Action {
  run: (target: SessionTarget) => void;
  enabled?: (target: SessionTarget) => boolean;
}

function available(
  definition: CommandDefinition,
  shortcuts: readonly string[],
  enabled: boolean,
): AvailableCommand {
  return { ...definition, shortcuts, enabled };
}

/**
 * The shortcuts a command has now: the person's own when they changed them, else the defaults. It
 * also works outside the provider, such as in a test that draws one control, with the defaults.
 */
export function useShortcutsOf(id: CommandId): readonly string[] {
  const commands = useContext(CommandsContext);
  return (
    commands?.commands.find((command) => command.id === id)?.shortcuts ?? definitionOf(id).shortcuts
  );
}

/** Whether a dialog or a menu is on screen. */
function overlayIsOpen(): boolean {
  return (
    document.querySelector(
      '[role="dialog"], [role="alertdialog"], [role="menu"], [data-message-box-list]',
    ) !== null
  );
}

function findMessageBox(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-message-box]");
}

async function toggleFullScreen() {
  if (!isTauri()) return;
  const window = getCurrentWindow();
  await window.setFullscreen(!(await window.isFullscreen()));
}

/**
 * Makes every command in the registry runnable, and listens for their shortcuts. This is the one
 * place that knows what each command does.
 */
export function CommandsProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const router = useRouter();
  const history = useNavigationHistory();
  const toggleSidebar = useLayoutStore((state) => state.toggleSidebar);
  const toggleInspector = useLayoutStore((state) => state.toggleInspector);
  const showPanel = useLayoutStore((state) => state.show);
  const sessionOpen = useLayoutStore((state) => state.sessionOpen);
  const setPaletteOpen = useOverlayStore((state) => state.setPaletteOpen);
  const setCheatSheetOpen = useOverlayStore((state) => state.setCheatSheetOpen);
  const { appearance, keyboard } = useSettings();
  const { zoom, showStatusBar, rowDetail } = appearance;
  const changed = keyboard.shortcuts;
  const { mutate: changeSetting } = useChangeSetting();
  // Stopping a reply is offered while one is running; the list of commands follows it.
  const replying = useRepliesStore((state) => state.busy);
  const openSession = useRepliesStore((state) => state.sessionId);
  const openAgent = useRepliesStore((state) => state.agent);
  const bypassAllowed = useSettings().agents.allowBypassPermissions;
  const queryClient = useQueryClient();
  const { data: sessionList = noSessions } = useQuery(sessionListQuery);
  const runSessionAction = useSessionActions();

  const startSession = useStartSession();
  const openFolder = useOpenFolder();

  const value = useMemo<Commands>(() => {
    // A command for a session acts on its target (`SessionTarget`). It applies when its action is
    // in that session's menu (ADR 0036).
    const sessionCommand = (action: SessionAction): Action => ({
      run: ({ id, fromRow }) => {
        if (id !== undefined) runSessionAction(action, id, fromRow);
      },
      enabled: ({ id }) => {
        const session = id === undefined ? undefined : findSession(sessionList, id);
        if (session === undefined || !actionsFor(session).includes(action)) return false;
        if (action !== "addFolder" && action !== "moveFolder") return true;
        // A session's folders change only between replies (#298).
        const last = queryClient.getQueryData(sessionQuery(session.id).queryKey)?.turns.at(-1);
        return foldersBlocked(session.archivedAt !== null, replyStateOf(last)) === null;
      },
    });
    // What the page knows of each reply is what the sidebar marks (`useReplyState`).
    const nextWaiting = () =>
      nextSession(sessionList, openSession, ({ id }) => {
        const last = queryClient.getQueryData(sessionQuery(id).queryKey)?.turns.at(-1);
        return replyStateOf(last) === "waiting";
      });
    const actions: Record<CommandId, Action> = {
      "palette.open": { run: () => setPaletteOpen(true) },
      // A new session works where the open one does, or in the Playground (ADR 0039). The welcome
      // state, and an open session with no turns yet, already are one: the command goes to its
      // message box instead of starting another (#210).
      "session.new": {
        run: () => {
          const open =
            openSession === undefined
              ? undefined
              : queryClient.getQueryData(sessionQuery(openSession).queryKey);
          const onWelcome = openSession === undefined && router.state.location.pathname === "/";
          const openIsNew =
            open !== undefined && open.turns.length === 0 && open.archivedAt === null;
          if (onWelcome || openIsNew) {
            findMessageBox()?.focus();
            return;
          }
          const project =
            openSession === undefined ? undefined : findSession(sessionList, openSession);
          void startSession(project?.projectId);
        },
      },
      "folder.open": {
        run: () => {
          void openFolder().then(async (project) => {
            if (project) await startSession(project.id);
          });
        },
      },
      "reply.stop": {
        run: () => {
          const { sessionId } = useRepliesStore.getState();
          if (sessionId) {
            ipc.stopReply(sessionId).catch((error: unknown) => {
              showErrorToast(toAppError(error));
            });
          }
        },
        enabled: () => replying,
      },
      // The open Claude session moves to the next permission mode, at once (ADR 0044).
      "permissionMode.next": {
        run: () => {
          if (openSession === undefined) return;
          const key = sessionQuery(openSession).queryKey;
          const mode = queryClient.getQueryData(key)?.permissionMode ?? "manual";
          ipc
            .setSessionPermissionMode(openSession, nextPermissionMode(mode, bypassAllowed))
            .then(() => queryClient.invalidateQueries({ queryKey: key }))
            .catch((error: unknown) => {
              showErrorToast(toAppError(error));
            });
        },
        enabled: () => {
          const session =
            openSession === undefined ? undefined : findSession(sessionList, openSession);
          return openAgent === "claude" && session !== undefined && session.archivedAt === null;
        },
      },
      "session.newLinked": sessionCommand("link"),
      "session.copy": sessionCommand("copy"),
      "session.addFolder": sessionCommand("addFolder"),
      "session.moveFolder": sessionCommand("moveFolder"),
      "session.rename": sessionCommand("rename"),
      "session.pin": sessionCommand("pin"),
      "session.unpin": sessionCommand("unpin"),
      "session.archive": sessionCommand("archive"),
      "session.unarchive": sessionCommand("unarchive"),
      "session.delete": sessionCommand("delete"),
      // From the session on screen on, in the sidebar's order, and around (#410).
      "session.nextWaiting": {
        run: () => {
          const next = nextWaiting();
          if (next) void navigate({ to: "/session/$id", params: { id: next.id } });
        },
        enabled: () => nextWaiting() !== undefined,
      },
      "archived.open": { run: () => void navigate({ to: "/archived" }) },
      "plugins.open": {
        run: () => void navigate({ to: "/plugins/$tab", params: { tab: firstPluginsTab } }),
      },
      "claudeCode.open": {
        run: () => void navigate({ to: "/claude/$tab", params: { tab: firstClaudeCodeTab } }),
      },
      "settings.open": {
        run: () => void navigate({ to: "/settings/$tab", params: { tab: "general" } }),
      },
      "sidebar.toggle": { run: toggleSidebar },
      // The inspector is about the open session, so it waits for one (#408).
      "inspector.toggle": { run: toggleInspector, enabled: () => sessionOpen },
      // Changes is read whenever it is asked for (ADR 0070).
      "changes.show": {
        run: () => {
          showPanel("inspector", true);
          void queryClient.invalidateQueries({ queryKey: ["project-changes"] });
        },
        enabled: () => sessionOpen,
      },
      "statusBar.toggle": {
        run: () => changeSetting({ appearanceShowStatusBar: !showStatusBar }),
      },
      "rowDetail.next": {
        run: () => changeSetting({ appearanceRowDetail: nextRowDetail(rowDetail) }),
      },
      // Only a session has a message box; the command waits for one.
      "messageBox.focus": {
        run: () => findMessageBox()?.focus(),
        enabled: () => findMessageBox() !== null,
      },
      "window.fullScreen": {
        run: () =>
          void toggleFullScreen().catch((error: unknown) => {
            reportFailure("Switching full screen", error);
          }),
      },
      "shortcuts.show": { run: () => setCheatSheetOpen(true) },
      "navigate.back": { run: history.onBack, enabled: () => history.canGoBack },
      "navigate.forward": { run: history.onForward, enabled: () => history.canGoForward },
      "focus.next": { run: () => moveToArea(1) },
      "focus.previous": { run: () => moveToArea(-1) },
      "zoom.in": { run: () => changeSetting({ appearanceZoom: nextZoom(zoom, "in") }) },
      "zoom.out": { run: () => changeSetting({ appearanceZoom: nextZoom(zoom, "out") }) },
      "zoom.reset": {
        run: () => changeSetting({ appearanceZoom: defaultSettings.appearance.zoom }),
      },
    };
    const targetNow = () => sessionTargetNow(openSession);
    // A person's own shortcuts replace the defaults everywhere the shortcut is shown or used.
    const commandsFor = (target: SessionTarget) =>
      commandDefinitions.map((definition) =>
        available(
          definition,
          effectiveShortcuts(definition, changed),
          actions[definition.id].enabled?.(target) ?? true,
        ),
      );
    return {
      commands: commandsFor(targetNow()),
      commandsFor,
      targetNow,
      run: (id, target = targetNow()) => {
        const action = actions[id];
        if (!(action.enabled?.(target) ?? true)) return false;
        action.run(target);
        return true;
      },
    };
  }, [
    navigate,
    router,
    startSession,
    openFolder,
    history,
    toggleSidebar,
    toggleInspector,
    showPanel,
    sessionOpen,
    setPaletteOpen,
    setCheatSheetOpen,
    zoom,
    showStatusBar,
    rowDetail,
    changeSetting,
    changed,
    replying,
    openSession,
    openAgent,
    bypassAllowed,
    queryClient,
    sessionList,
    runSessionAction,
  ]);

  // A shortcut edited by hand that is not one is left out where it is used, and said in the log.
  useEffect(() => {
    for (const { command, text } of unreadableShortcuts(changed)) {
      logger.warn(
        "shortcuts",
        `"${text}" in the settings for ${command} is not a shortcut, so it was left out`,
      );
    }
  }, [changed]);

  useEffect(() => {
    const bindings = value.commands.flatMap((command) =>
      command.shortcuts.flatMap((text) => {
        const shortcut = parseShortcut(text);
        return shortcut ? [{ id: command.id, shortcut }] : [];
      }),
    );
    const onKeyDown = (event: KeyboardEvent) => {
      // A control that handled the key itself, such as a menu or a field, keeps it. A tooltip that
      // Esc closed is no control.
      if (event.defaultPrevented && !onlyClosedATooltip(event)) return;
      // A key that is part of writing a character (an input method's Esc) is not a command.
      if (event.isComposing) return;
      const id = commandForKey(event, bindings);
      if (id === undefined) return;
      // Esc closes a dialog or a menu first; it stops a reply only when none is open.
      if (event.key === "Escape" && overlayIsOpen()) return;
      const ran = value.run(id);
      // The app owns this shortcut, so the browser engine must not also act on it (Ctrl+L,
      // Alt+Left, F11 ...). A plain key that did nothing, such as Esc with no reply running, is
      // left for whoever wants it.
      if (ran || event.ctrlKey || event.altKey || event.shiftKey) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [value]);

  return <CommandsContext.Provider value={value}>{children}</CommandsContext.Provider>;
}
