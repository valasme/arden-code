import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Mark } from "@/components/brand/Logo";
import { Kbd } from "@/components/ui/kbd";
import { useShortcutsOf } from "@/features/commands/CommandsProvider";
import type { CommandId } from "@/features/commands/registry";
import { useSettings } from "@/features/settings/useSettings";
import { formatShortcut } from "@/features/commands/shortcuts";
import {
  type AgentKind,
  type Effort,
  type Model,
  type PermissionMode,
  type Project,
} from "@/ipc/bindings";
import { demoSession, newSessionQuery, noSessions, sessionListQuery } from "@/ipc/queries";
import { useDraftsStore, WELCOME_DRAFT } from "@/state/drafts";

import { AgentMenu } from "./AgentMenu";
import { EffortMenu } from "./EffortMenu";
import { Figures } from "./Figures";
import { MessageBox } from "./MessageBox";
import { ModelMenu, useModelName } from "./ModelMenu";
import { PermissionModeMenu } from "./PermissionModeMenu";
import { ProjectMenu } from "./ProjectMenu";
import { latestProjectId, PLAYGROUND_ID, projectsByUse } from "./sessionList";
import { useOpenFolder } from "./useOpenFolder";
import { useSendMessage } from "./useSendMessage";
import { effortsFor } from "./claudeCatalog";
import { useClaudeCatalog } from "./useClaudeCatalog";
import { useHandledSlashCommands, useSlashCommands } from "./useHandledSlashCommands";
import { useStartSession } from "./useStartSession";
import { useTrustGate } from "./useTrustGate";
import { useUltrathink } from "./ultrathink";
import { useUnavailableAgents } from "./useUnavailableAgents";

function Hint({ command, label }: { command: CommandId; label: string }) {
  const [shortcut] = useShortcutsOf(command);

  return (
    <li className="flex items-center gap-2 text-xs text-muted-foreground">
      {shortcut ? <Kbd>{formatShortcut(shortcut)}</Kbd> : null}
      {label}
    </li>
  );
}

/**
 * What the session view shows when no session is open (ADR 0032): the mark, a question naming the
 * chosen agent, the message box with the agent and project menus of an empty session, and three
 * shortcuts. The project starts as the project of the latest session, else the Playground, and the
 * agent as a new session there would take, until the person chooses one (councils Q1). Sending
 * starts a session with them, opens it and sends the message; Claude first asks to trust a folder.
 */
export function Welcome() {
  const { t } = useTranslation();
  const startSession = useStartSession();
  const send = useSendMessage();
  const openFolder = useOpenFolder();
  const unavailable = useUnavailableAgents();
  const { data: list = noSessions } = useQuery(sessionListQuery);
  // What the menus were set to stays while the person is away (ADR 0046).
  const {
    agent: chosenAgent,
    projectId: chosenProject,
    model: chosenModel,
    effort: chosenEffort,
    permissionMode: chosenMode,
  } = useDraftsStore((state) => state.welcomeChoices);
  const chooseOnWelcome = useDraftsStore((state) => state.chooseOnWelcome);
  const forgetWelcomeChoices = useDraftsStore((state) => state.forgetWelcomeChoices);
  const giveBack = useDraftsStore((state) => state.giveBack);
  const setChosenAgent = (agent: AgentKind) => {
    chooseOnWelcome({ agent });
  };
  const setChosenProject = (projectId: string) => {
    chooseOnWelcome({ projectId });
  };
  const setChosenModel = (model: Model | null) => {
    chooseOnWelcome({ model });
  };
  const setChosenEffort = (effort: Effort | null) => {
    chooseOnWelcome({ effort });
  };
  const setChosenMode = (permissionMode: PermissionMode) => {
    chooseOnWelcome({ permissionMode });
  };
  const { gate, dialog: trustDialog } = useTrustGate();
  // Once this page has started a session, its message box is that session's already.
  const starting = useDraftsStore((state) => state.starting);
  const [startedBefore] = useState(starting);
  const draft = starting === null || starting === startedBefore ? WELCOME_DRAFT : starting;
  const { ultrathink, setUltrathink, carrying } = useUltrathink(draft);
  const bypassAllowed = useSettings().agents.allowBypassPermissions;

  // A chosen project that was removed while the person was away is chosen no longer.
  const chosenListed =
    chosenProject !== undefined &&
    list.projects.some((listing) => listing.project.id === chosenProject);
  const projectId =
    (chosenListed ? chosenProject : undefined) ?? latestProjectId(list) ?? PLAYGROUND_ID;
  const project: Project | undefined = list.projects.find(
    (listing) => listing.project.id === projectId,
  )?.project;
  // What a new session there with the chosen agent starts with, until the person chooses
  // otherwise (ADR 0041 and 0044). Until Rust has answered, or where there is no Rust, the Demo
  // agent.
  const inherited = useQuery(newSessionQuery(projectId, chosenAgent ?? null)).data ?? demoSession;
  const agent = chosenAgent ?? inherited.agent;
  const model = chosenModel === undefined ? inherited.model : chosenModel;
  const effort = chosenEffort === undefined ? inherited.effort : chosenEffort;
  const mode = chosenMode ?? inherited.permissionMode;
  const catalog = useClaudeCatalog(agent === "claude", projectId);
  const modelName = useModelName();
  const runHandled = useHandledSlashCommands();
  const slashCommands = useSlashCommands(catalog);

  const start = async (text: string, instruction?: string) => {
    // One call, so a session is made as the menus show it or not at all. Only Claude shows the
    // model, effort and permission mode; another agent starts as it inherits.
    // Read when sending, not from this render: /plan may have just chosen Plan mode (#214).
    const permissionMode =
      useDraftsStore.getState().welcomeChoices.permissionMode ?? inherited.permissionMode;
    const id = await startSession(
      projectId,
      agent === "claude" ? { agent, model, effort, permissionMode } : { ...inherited, agent },
      async (sessionId) => {
        // The next session starts from what it inherits again.
        forgetWelcomeChoices();
        // A message the session could not take stays with it, in its message box (#289).
        if (!(await send(sessionId, text, instruction))) giveBack(sessionId, text);
      },
    );
    return id !== undefined;
  };

  return (
    <main className="flex h-full flex-col items-center justify-center gap-6 overflow-y-auto p-6">
      <Mark className="size-11" />
      <div className="flex flex-col items-center gap-1 text-center">
        <h1 className="text-xl font-semibold text-balance">{t(`agents.${agent}.question`)}</h1>
      </div>
      <MessageBox
        draft={draft}
        // As wide as a session's message box, so its lower line fits on one row (#127).
        className="w-full max-w-[45rem] px-0 pb-0"
        ownArea={false}
        agent={agent}
        busy={false}
        files={{ projectId }}
        choices={
          <>
            <AgentMenu agent={agent} unavailable={unavailable} onChoose={setChosenAgent} />
            <ProjectMenu
              projectId={projectId}
              projects={projectsByUse(list)}
              onChoose={setChosenProject}
              onOpenFolder={() => {
                void openFolder().then((opened) => {
                  if (opened) setChosenProject(opened.id);
                });
              }}
            />
            {agent === "claude" ? (
              <>
                <ModelMenu model={model} models={catalog.models} onChoose={setChosenModel} />
                <EffortMenu
                  effort={effort}
                  levels={effortsFor(catalog, model)}
                  modelName={model ? modelName(model, catalog.models) : undefined}
                  ultrathink={ultrathink}
                  onUltrathink={setUltrathink}
                  onChoose={setChosenEffort}
                />
                <PermissionModeMenu
                  mode={mode}
                  bypassAllowed={bypassAllowed}
                  onChoose={setChosenMode}
                />
              </>
            ) : null}
          </>
        }
        figures={agent === "claude" ? <Figures /> : null}
        {...(agent === "claude"
          ? {
              slash: { commands: slashCommands, terminalCommands: catalog.terminalCommands },
              ultrathink: {
                on: ultrathink,
                onTurnOff: () => {
                  setUltrathink(false);
                },
              },
            }
          : {})}
        onSend={carrying((text) => {
          // There is no session yet to rename, clear, copy from or export (ADR 0042, #214).
          const handled =
            agent === "claude" &&
            runHandled(text, {
              catalog,
              chooseModel: setChosenModel,
              chooseEffort: setChosenEffort,
              clear: () => undefined,
              plan: () => {
                setChosenMode("plan");
              },
              agent,
              projectId,
            });
          if (handled === true || handled instanceof Promise) return handled;
          // /plan leaves its task to send, which starts the session (#214), and /subtask itself,
          // with what Claude is told in its place (ADR 0077).
          const { send: message, instruction } = handled === false ? { send: text } : handled;
          return gate(agent, project, () => start(message, instruction));
        })}
        onStop={() => {}}
      />
      <ul className="flex flex-wrap justify-center gap-x-5 gap-y-2">
        <Hint command="palette.open" label={t("welcome.palette")} />
        <Hint command="session.new" label={t("welcome.newSession")} />
        <Hint command="settings.open" label={t("welcome.settings")} />
      </ul>
      {trustDialog}
    </main>
  );
}
