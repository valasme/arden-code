import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import type { ClaudeCodeTab } from "@/features/claudeCode/tabs";
import { useCommands } from "@/features/commands/CommandsProvider";
import { writeClipboard } from "@/lib/clipboard";
import { commands as ipc } from "@/ipc/bindings";
import type { AgentKind, Catalog, Effort, Model, SlashCommand, Turn } from "@/ipc/bindings";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";

import {
  type D7CodeArgumentCommand,
  type D7CodeSlashCommand,
  isTerminalSlashCommand,
  parseHandledSlashCommand,
  type TerminalSlashCommand,
  terminalSlashCommands,
  resolveEffort,
  resolveModel,
  subtaskInstruction,
  withD7CodeSlashCommands,
} from "./slashCommands";
import { replyBack, transcriptOf } from "./transcriptText";
import { type CopyOptions, sayNothingToCopy } from "./useCopySession";

/**
 * The pages the slash commands that Arden Code answers with a page open: Claude Code's own release
 * notes and the page where a Claude plan is changed (#214), and claude.ai's privacy settings, its
 * usage page and the gallery of artifacts (ADR 0072).
 */
const pages = {
  "release-notes": "https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md",
  upgrade: "https://claude.ai/upgrade",
  "privacy-settings": "https://claude.ai/settings/data-privacy-controls",
  "rate-limit-options": "https://claude.ai/settings/usage",
  artifacts: "https://claude.ai/code/artifacts",
} as const satisfies Partial<Record<D7CodeSlashCommand, string>>;

/** What the slash commands that Arden Code runs itself act on (ADR 0042, #214). */
export interface HandledActions {
  catalog: Catalog;
  chooseModel: (model: Model | null) => void;
  chooseEffort: (effort: Effort | null) => void;
  /** Renames the session; with no name, asks for one. None where there is no session yet. */
  rename?: (name: string) => void;
  /** Starts a new session, as New session does. */
  clear: () => void;
  /** Switches the session, or the one about to start, to Plan mode. */
  plan: () => void;
  /** Lists the person's messages to rewind to (ADR 0071). None where there is no session yet. */
  rewind?: () => void;
  /**
   * Ends the session's Claude Code, for its next message to start again (ADR 0072). Answers
   * whether it was ended, so the command stays in the box when the person kept the background work
   * running instead (ADR 0077). None where there is no session yet.
   */
  restart?: () => Promise<boolean>;
  /**
   * Adds the folder typed, or chosen in the folder dialog when none is, to the session (ADR 0074).
   * Answers whether it was added, so the command stays in the box when it was not. None where
   * there is no session yet.
   */
  addFolder?: (typed: string) => Promise<boolean>;
  /** Moves the session to the folder typed, or chosen, as `addFolder` adds one (ADR 0074). */
  moveFolder?: (typed: string) => Promise<boolean>;
  /**
   * Asks a side question, or with none opens the latest answer again (ADR 0075). Answers whether
   * it was asked, as `addFolder` does. None where there is no session yet.
   */
  askSide?: (question: string) => true | Promise<boolean>;
  /**
   * Copies the session into a linked session, named `name` if given, and opens the copy or sends
   * `prompt` in it (ADR 0076). Answers whether it was copied, as `addFolder` does. None where
   * there is no session yet.
   */
  copySession?: (options: CopyOptions) => Promise<boolean>;
  /**
   * Opens the session's background work (ADR 0077). Answers whether there is any to show. None
   * where there is no session yet.
   */
  showBackgroundWork?: () => boolean;
  /**
   * Reads every turn of the session, for /copy and /export: the page may hold only the latest
   * (ADR 0101). None where there is no session yet.
   */
  turns?: () => Promise<readonly Turn[]>;
  /** The agent the session works with, named in /export. */
  agent: AgentKind;
  /**
   * The project the session works in, or the one it would start in: /memory, /permissions,
   * /hooks, /skills and /skill-doctor open its tab of the Claude Code page.
   */
  projectId: string;
}

/**
 * What a message was: not one of Arden Code's commands (`false`), one it ran (`true`), one it ran
 * that leaves a message to send as usual, such as the task after `/plan` (`{ send }`), with what
 * the agent is told in its place when that differs, as for `/subtask` (`{ send, instruction }`,
 * ADR 0077), or one it is running, which says once done whether it ran, so that the command stays
 * in the box when it did not, such as `/add-dir` for a folder the person did not trust (ADR 0074).
 */
export type Handled = boolean | { send: string; instruction?: string } | Promise<boolean>;

/** Every turn of the session, or none where there is no session; a failure is said in a notice. */
function everyTurn(actions: HandledActions): Promise<readonly Turn[]> {
  return (actions.turns?.() ?? Promise.resolve([])).catch((error: unknown) => {
    showErrorToast(toAppError(error));
    return [];
  });
}

/** Opens a page in the browser; a failure is said in a notice. */
function openLink(url: string) {
  ipc.openLink(url, false).catch((error: unknown) => {
    showErrorToast(toAppError(error));
  });
}

/** Puts text on the clipboard and says `done`; a failure is said in a notice. */
function copy(text: string, done: string) {
  writeClipboard(text)
    .then(() => toast.success(done))
    .catch((error: unknown) => {
      showErrorToast(toAppError(error));
    });
}

/** The slash commands of the message box: Claude Code's, then Arden Code's own (#214). */
export function useSlashCommands(catalog: Catalog): SlashCommand[] {
  const { t } = useTranslation();
  return withD7CodeSlashCommands(
    catalog.commands,
    (name: D7CodeSlashCommand) => t(`sessions.slash.own.${name}`),
    (name: D7CodeArgumentCommand) => t(`sessions.slash.hint.${name}`),
  );
}

/**
 * Runs a message that is a slash command Arden Code runs itself instead of sending it to Claude
 * Code: the four that change what Arden Code also holds (ADR 0042), `/model`, `/effort`, `/rename`
 * and `/clear`, and those Claude Code runs only in its own terminal, each with what Arden Code has
 * for it (#214). What cannot be done, such as a model that Claude Code does not list, is said in a
 * notice.
 */
export function useHandledSlashCommands() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { run } = useCommands();

  const openSettings = (tab: "agents" | "keyboard" | "appearance") =>
    void navigate({ to: "/settings/$tab", params: { tab } });

  /** Opens a tab of the Claude Code page on a project, Skills by tokens for /skill-doctor. */
  const openClaudeCode = (tab: ClaudeCodeTab, project: string, sort?: "tokens") =>
    void navigate({ to: "/claude/$tab", params: { tab }, search: { project, sort } });

  /** What a command Claude Code runs only in its own terminal says, typed here (ADR 0072). */
  const inTerminal = (name: TerminalSlashCommand): string => {
    const command = `/${name}`;
    const ending = terminalSlashCommands[name];
    if (ending === "signIn") return t("sessions.slash.inTerminal", { command });
    const notice = t("sessions.slash.terminalOnly", { command });
    if (ending === "settings") return `${notice} ${t("sessions.slash.terminalSettings")}`;
    if (ending === "report") return `${notice} ${t("sessions.slash.terminalReport")}`;
    return notice;
  };

  return (text: string, actions: HandledActions): Handled => {
    const command = parseHandledSlashCommand(text);
    if (!command) return false;
    if (isTerminalSlashCommand(command.kind)) {
      toast.info(inTerminal(command.kind));
      return true;
    }
    switch (command.kind) {
      case "model": {
        const model = resolveModel(actions.catalog, command.argument);
        if (model) actions.chooseModel(model.model);
        else if (command.argument === "") toast.info(t("sessions.slash.modelUsage"));
        else toast.error(t("sessions.slash.noModel", { name: command.argument }));
        return true;
      }
      case "effort": {
        const effort = resolveEffort(command.argument);
        if (effort) actions.chooseEffort(effort.effort);
        else toast.info(t("sessions.slash.effortUsage"));
        return true;
      }
      case "rename": {
        if (actions.rename) actions.rename(command.argument);
        else toast.info(t("sessions.slash.renameLater"));
        return true;
      }
      case "clear": {
        actions.clear();
        return true;
      }
      case "plan": {
        actions.plan();
        return command.argument === "" ? true : { send: command.argument };
      }
      case "plugin": {
        run("plugins.open");
        return true;
      }
      case "resume": {
        run("palette.open");
        return true;
      }
      case "rewind": {
        if (actions.rewind) actions.rewind();
        else toast.info(t("sessions.rewind.nothing"));
        return true;
      }
      case "diff": {
        run("changes.show");
        return true;
      }
      case "restart": {
        const restarted = () => toast.info(t("sessions.slash.restarted"));
        // With no session, no Claude Code runs, and the next message starts one: the same notice
        // holds (#222).
        if (!actions.restart) {
          restarted();
          return true;
        }
        // The notice says a restart is coming only when Claude Code was ended; when it was not,
        // the error says why, and the command stays in the box to try again.
        return actions.restart().then(
          (ended) => {
            if (ended) restarted();
            return ended;
          },
          (error: unknown) => {
            showErrorToast(toAppError(error));
            return false;
          },
        );
      }
      case "add-dir": {
        if (actions.addFolder) return actions.addFolder(command.argument);
        toast.info(t("sessions.slash.foldersLater"));
        return true;
      }
      case "cd": {
        if (actions.moveFolder) return actions.moveFolder(command.argument);
        toast.info(t("sessions.slash.foldersLater"));
        return true;
      }
      case "btw": {
        if (actions.askSide) return actions.askSide(command.argument);
        toast.info(t("errors.ARD-AGT-033.action"));
        return true;
      }
      case "branch":
      case "fork": {
        if (!actions.copySession) {
          sayNothingToCopy(t);
          return true;
        }
        // /branch names the copy and opens it; /fork stays, and sends its task in the copy.
        return command.kind === "branch"
          ? actions.copySession({ name: command.argument, open: true })
          : actions.copySession({ prompt: command.argument, open: false });
      }
      case "subtask": {
        // With no task there is nothing to ask for: the command stays in the box (ADR 0077).
        if (command.argument === "") return Promise.resolve(false);
        // The session shows the command as typed; Claude is told what it stands for.
        return { send: text, instruction: subtaskInstruction(command.argument) };
      }
      case "tasks":
      case "workflows": {
        // A workflow is one of the rows (ADR 0077).
        if (!actions.showBackgroundWork?.()) toast.info(t("sessions.backgroundWork.nothing"));
        return true;
      }
      case "memory":
      case "permissions":
      case "hooks":
      case "skills": {
        // The Claude Code page's tab of that name, on the session's project (ADR 0079).
        openClaudeCode(command.kind, actions.projectId);
        return true;
      }
      case "skill-doctor": {
        // Claude Code would send it to Claude as a message (ADR 0079).
        openClaudeCode("skills", actions.projectId, "tokens");
        return true;
      }
      case "help": {
        run("shortcuts.show");
        return true;
      }
      case "status": {
        openSettings("agents");
        return true;
      }
      case "keybindings": {
        openSettings("keyboard");
        return true;
      }
      case "theme": {
        openSettings("appearance");
        return true;
      }
      case "copy": {
        // A count back from the last reply, as a whole number from 1; nothing typed is 1.
        if (command.argument !== "" && !/^[1-9]\d*$/.test(command.argument)) {
          toast.info(t("sessions.slash.copyUsage"));
          return true;
        }
        const back = command.argument === "" ? 1 : Number(command.argument);
        return everyTurn(actions).then((turns) => {
          const reply = replyBack(turns, back);
          if (reply !== undefined) copy(reply, t("sessions.slash.copied"));
          else if (back === 1) toast.info(t("sessions.slash.nothingToCopy"));
          else toast.info(t("sessions.slash.notThatMany"));
          return true;
        });
      }
      case "export": {
        return everyTurn(actions).then((turns) => {
          const transcript = transcriptOf(turns, {
            you: t("sessions.slash.you"),
            agent: t(`agents.${actions.agent}.name`),
            backgroundWork: t("sessions.backgroundWork.finished"),
          });
          if (transcript === "") toast.info(t("sessions.slash.nothingToCopy"));
          else copy(transcript, t("sessions.slash.exported"));
          return true;
        });
      }
      case "release-notes":
      case "upgrade":
      case "privacy-settings":
      case "rate-limit-options":
      case "artifacts": {
        openLink(pages[command.kind]);
        return true;
      }
      default: {
        return false;
      }
    }
  };
}
