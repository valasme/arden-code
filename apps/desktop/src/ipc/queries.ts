import { type QueryClient, type QueryKey, queryOptions } from "@tanstack/react-query";
import { isTauri } from "@tauri-apps/api/core";

import { defaultSettings } from "@/ipc/defaults.gen";

import { fallbackSystemPreferences } from "@/features/settings/systemPreferences";
import { saysAnything } from "@/features/sessions/claudeCatalog";

import {
  type Catalog,
  type AgentKind,
  commands,
  type NewSession,
  type Session,
  type SessionList,
  TURN_PAGE,
  type UpdateStatus,
  type UsageLimits,
} from "./bindings";

/**
 * The plugins the agents have installed (ADR 0053), read from the agent's own commands each time
 * the page asks: the person may have changed them in a terminal.
 */
export const installedPluginsQuery = queryOptions({
  queryKey: ["plugins", "installed"],
  queryFn: () => commands.installedPlugins(),
  staleTime: 0,
  retry: false,
});

/**
 * Every plugin the person's marketplaces offer (ADR 0053). Rust reads it once in a run of Arden
 * Code and keeps it; Refresh asks for it afresh.
 */
export const pluginCatalogQuery = queryOptions({
  queryKey: ["plugins", "catalog"],
  queryFn: () => commands.pluginCatalog(false),
  staleTime: Number.POSITIVE_INFINITY,
  retry: false,
});

/** The marketplaces the person has added (ADR 0053), read from the agent each time it is shown. */
export const marketplacesQuery = queryOptions({
  queryKey: ["plugins", "marketplaces"],
  queryFn: () => commands.marketplaces(),
  staleTime: 0,
  retry: false,
});

/**
 * A project's memory files and what each costs in tokens (ADR 0079), read each time the Memory tab
 * asks: the person edits them in their own editor, and Claude Code may have to start to count them.
 */
export const memoryFilesQuery = (projectId: string) =>
  queryOptions({
    queryKey: ["claude-code", "memory", projectId],
    queryFn: () => commands.memoryFiles(projectId),
    staleTime: 0,
    retry: false,
    // The tab reads again on window focus itself (ADR 0079).
    refetchOnWindowFocus: false,
  });

/** The product name and version. They never change while the app runs. */
export const appInfoQuery = queryOptions({
  queryKey: ["app-info"],
  queryFn: () => commands.appInfo(),
  staleTime: Number.POSITIVE_INFINITY,
});

/**
 * The settings. Rust announces every change, so they are never fetched again: the events keep this
 * cache current.
 */
export const settingsQuery = queryOptions({
  queryKey: ["settings"],
  queryFn: () => (isTauri() ? commands.getSettings() : defaultSettings),
  staleTime: Number.POSITIVE_INFINITY,
});

/** The system's text size and regional format. Rust announces every change, like the settings. */
export const systemPreferencesQuery = queryOptions({
  queryKey: ["system-preferences"],
  queryFn: () => (isTauri() ? commands.getSystemPreferences() : fallbackSystemPreferences()),
  staleTime: Number.POSITIVE_INFINITY,
});

/** The system's and the web engine's names and versions. They do not change while the app runs. */
export const systemInfoQuery = queryOptions({
  queryKey: ["system-info"],
  queryFn: () => commands.getSystemInfo(),
  staleTime: Number.POSITIVE_INFINITY,
});

/** The newest log entries. They are read again when asked for. */
export const logsQuery = queryOptions({
  queryKey: ["logs"],
  queryFn: () => (isTauri() ? commands.readLogs() : { entries: [], unreadable: 0, limited: false }),
  // A read that fails says so at once, with Try again.
  retry: false,
  staleTime: 0,
  gcTime: 0,
});

/** The crash reports the person has not been told about. */
export const pendingCrashesQuery = queryOptions({
  queryKey: ["pending-crashes"],
  queryFn: () => (isTauri() ? commands.pendingCrashes() : []),
  staleTime: Number.POSITIVE_INFINITY,
});

/** The sessions as the sidebar lists them, before Rust has said, or where there is no Rust. */
export const noSessions: SessionList = { pinned: [], projects: [], archived: [] };

/**
 * The projects and their sessions, in the order the sidebar lists them. Read again after anything
 * changes a session: one is made, gets its title, or has a message sent.
 */
export const sessionListQuery = queryOptions({
  queryKey: ["sessions"],
  queryFn: () => (isTauri() ? commands.listSessions() : noSessions),
  staleTime: Number.POSITIVE_INFINITY,
  // Rust holds the list: reading it again at once fails the same way. The pages offer Try again.
  retry: false,
});

/**
 * Where what a new session starts with is kept. It is under the key of the list of sessions, so it
 * is read again whenever the list is.
 */
export const newSessionKey = ["sessions", "new-session"] as const;

/** What a new session starts with where there is no Rust: the Demo agent, as it is. */
export const demoSession: NewSession = {
  agent: "demo",
  model: null,
  effort: null,
  permissionMode: "manual",
};

/**
 * What a new session in a project starts with (ADR 0039, 0041 and 0044): the agent given, else the
 * one the agent rule picks, with the model, effort and permission mode it inherits, never Bypass
 * permissions. For the welcome screen's choices.
 */
export const newSessionQuery = (projectId: string, agent: AgentKind | null) =>
  queryOptions({
    queryKey: [...newSessionKey, projectId, agent],
    queryFn: (): Promise<NewSession> =>
      isTauri() ? commands.newSession(projectId, agent) : Promise.resolve(demoSession),
    staleTime: Number.POSITIVE_INFINITY,
  });

/** How often Rust is asked for Claude Code's commands and models while it has none (ADR 0042). */
const CATALOG_RETRY_MS = 1500;
/** How many times it is asked again: Claude Code may not be installed. */
const CATALOG_RETRIES = 20;

/**
 * What Claude Code says it can do in a project: its slash commands and models (ADR 0042), the
 * project's own commands, skills and plugins among them. Rust has them once a Claude Code has been
 * heard in the project's folder, so until then the page asks again, a few times.
 */
export const claudeCatalogQuery = (projectId: string) =>
  queryOptions({
    queryKey: ["claude-catalog", projectId],
    queryFn: (): Promise<Catalog> =>
      isTauri()
        ? commands.claudeCatalog(projectId)
        : Promise.resolve({ commands: [], models: [], terminalCommands: [] }),
    staleTime: Number.POSITIVE_INFINITY,
    // It asks again by itself below, and a read again after a plugin change says when it failed.
    retry: false,
    refetchInterval: (query) => {
      const asked = query.state.dataUpdateCount + query.state.errorUpdateCount;
      return saysAnything(query.state.data) || asked > CATALOG_RETRIES ? false : CATALOG_RETRY_MS;
    },
  });

/**
 * One session with its latest turns, and how many came before them: a long session comes by page
 * (ADR 0101). Read again, it keeps as many turns as the page had. While a reply streams the cache
 * is updated from the channel, so it is never fetched again on its own.
 */
export const sessionQuery = (id: string) =>
  queryOptions({
    queryKey: ["session", id],
    queryFn: ({ client }) =>
      commands.getSession(
        id,
        client.getQueryData<Session>(["session", id])?.turns.length ?? TURN_PAGE,
      ),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });

/**
 * A session's added folders, each saying whether it is there (ADR 0074). Read again each time
 * they are shown, since a folder can go and come back, as a drive does.
 */
export const addedFoldersQuery = (sessionId: string) =>
  queryOptions({
    queryKey: ["session", sessionId, "added-folders"],
    queryFn: () => commands.addedFolders(sessionId),
    staleTime: 0,
    retry: false,
  });

/**
 * A session's background work, as its agent last told it (ADR 0077). Rust announces each change,
 * so it is never fetched again on its own.
 */
export const backgroundWorkQuery = (sessionId: string) =>
  queryOptions({
    queryKey: ["session", sessionId, "background-work"],
    queryFn: () => commands.backgroundWork(sessionId),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });

/** Which agent programs are installed. Looked for again when asked, since the person may install one. */
export const agentsQuery = queryOptions({
  queryKey: ["agents"],
  // What Rust found after it started; Settings → Agents asks for a fresh look itself.
  queryFn: () => (isTauri() ? commands.detectAgents(false) : []),
  staleTime: 0,
  gcTime: 0,
});

/** Whether Git and the host CLIs are installed (#227). Settings → Git looks again when asked. */
export const gitClisQuery = queryOptions({
  queryKey: ["git-clis"],
  // What Rust found after it started, or a look of its own if that is not done yet.
  queryFn: () => (isTauri() ? commands.detectGitClis(false) : []),
  staleTime: 0,
  gcTime: 0,
});

/**
 * The person's usage limits, as Claude Code last reported them (ADR 0043). Rust announces each
 * change, so they are never fetched again on their own.
 */
export const usageLimitsQuery = queryOptions({
  queryKey: ["usage-limits"],
  queryFn: (): Promise<UsageLimits> =>
    isTauri() ? commands.usageLimits() : Promise.resolve({ report: "unknown", windows: [] }),
  staleTime: Number.POSITIVE_INFINITY,
});

/** Where the update is. Rust announces every change, so it is never fetched again on its own. */
export const updateStatusQuery = queryOptions({
  queryKey: ["update-status"],
  queryFn: (): Promise<UpdateStatus> =>
    isTauri() ? commands.getUpdateStatus() : Promise.resolve({ state: "idle" }),
  staleTime: Number.POSITIVE_INFINITY,
});

/**
 * Reads a query's data from Rust again, and keeps the answer only if nothing changed the data while
 * it was being read: a change made in the meantime, such as one the person just made, is newer.
 */
export async function readAgain<T>(
  client: QueryClient,
  queryKey: QueryKey,
  read: () => Promise<T>,
): Promise<void> {
  const updates = client.getQueryState(queryKey)?.dataUpdateCount;
  const answer = await read();
  if (client.getQueryState(queryKey)?.dataUpdateCount === updates) {
    client.setQueryData(queryKey, answer);
  }
}

/**
 * The hooks Claude Code runs in a project (ADR 0079), read each time the Hooks tab asks: the person
 * edits the settings files in their own editor, and Claude Code says which plugins it loads.
 */
export const claudeHooksQuery = (projectId: string) =>
  queryOptions({
    queryKey: ["claude-code", "hooks", projectId],
    queryFn: () => commands.claudeHooks(projectId),
    staleTime: 0,
    retry: false,
    // The tab reads again on window focus itself (ADR 0079).
    refetchOnWindowFocus: false,
  });

/**
 * The skills of a project (ADR 0079), read each time the Skills tab asks: Claude Code says what it
 * lists, and the person may change `skillOverrides` in their own editor or in a terminal.
 */
export const claudeSkillsQuery = (projectId: string) =>
  queryOptions({
    queryKey: ["claude-code", "skills", projectId],
    queryFn: () => commands.claudeSkills(projectId),
    staleTime: 0,
    retry: false,
    // The tab reads again on window focus itself (ADR 0079).
    refetchOnWindowFocus: false,
  });

export const claudePermissionRulesQuery = (projectId: string) =>
  queryOptions({
    queryKey: ["claude-code", "permissions", projectId],
    queryFn: () => commands.claudePermissionRules(projectId),
    staleTime: 0,
    retry: false,
    // The tab reads again on window focus itself (ADR 0079).
    refetchOnWindowFocus: false,
  });
