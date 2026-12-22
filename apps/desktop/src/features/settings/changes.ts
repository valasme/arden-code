import type { QueryClient } from "@tanstack/react-query";

import type { SettingChange, Settings } from "@/ipc/bindings";
import { defaultSettings } from "@/ipc/defaults.gen";
import { settingsQuery } from "@/ipc/queries";

// Settings changes on their way to Rust. Rust's settings are the ones that count: the screen shows
// the last settings Rust sent, with the changes not yet answered laid over them in the order they
// were made. So an answer, a failure or a hand edit only moves the settings it is about.

/** A change, or a read of the settings, waiting for Rust's answer. */
export interface Ticket {
  readonly change: SettingChange | undefined;
  /** How many announcements of Rust's had been heard when it began. */
  readonly heardAt: number;
  readonly saved: Promise<boolean>;
  readonly settle: (saved: boolean) => void;
}

interface Waiting {
  /** The last settings Rust sent; unknown until something waits. */
  rust: Settings | undefined;
  /** How many announcements of Rust's were heard. They come in the order Rust made the changes. */
  heard: number;
  changes: Set<Ticket>;
  /** Values shown while they are still being chosen, such as a slider being dragged, by owner. */
  previews: Map<object, SettingChange>;
}

const waitingFor = new WeakMap<QueryClient, Waiting>();

function waitingOf(client: QueryClient): Waiting {
  let waiting = waitingFor.get(client);
  if (!waiting) {
    waiting = { rust: undefined, heard: 0, changes: new Set(), previews: new Map() };
    waitingFor.set(client, waiting);
  }
  // With nothing waiting, what is on the screen is what Rust last said, however it arrived.
  if (waiting.changes.size === 0 && waiting.previews.size === 0) {
    waiting.rust = client.getQueryData<Settings>(settingsQuery.queryKey) ?? waiting.rust;
  }
  return waiting;
}

function show(client: QueryClient, waiting: Waiting) {
  let settings = waiting.rust ?? defaultSettings;
  for (const { change } of waiting.changes) {
    if (change) settings = applyChange(settings, change);
  }
  for (const change of waiting.previews.values()) settings = applyChange(settings, change);
  client.setQueryData(settingsQuery.queryKey, settings);
}

/** Rust announced its settings: a change made anywhere, or a hand edit of the file. */
export function settingsHeard(client: QueryClient, settings: Settings) {
  const waiting = waitingOf(client);
  waiting.rust = settings;
  waiting.heard += 1;
  show(client, waiting);
}

/**
 * Starts a change, shown at once; without one, starts something that answers with the settings,
 * such as reading them again. A change chosen with a preview takes the preview's place.
 */
export function beginChange(client: QueryClient, change?: SettingChange, previewedBy?: object) {
  const waiting = waitingOf(client);
  let settle: ((saved: boolean) => void) | undefined;
  const saved = new Promise<boolean>((resolve) => {
    settle = resolve;
  });
  const ticket: Ticket = {
    change,
    heardAt: waiting.heard,
    saved,
    settle: (answer) => settle?.(answer),
  };
  waiting.changes.add(ticket);
  if (previewedBy) waiting.previews.delete(previewedBy);
  show(client, waiting);
  return ticket;
}

/**
 * Ends a change with Rust's answer: the settings after it, or `undefined` when it failed, which takes
 * back only this change. An answer is used only when Rust has announced nothing since the change
 * began: what it announced is newer, and the announcement of this change is on its way.
 */
export function endChange(client: QueryClient, ticket: Ticket, settings: Settings | undefined) {
  const waiting = waitingOf(client);
  if (!waiting.changes.delete(ticket)) return;
  if (settings && waiting.heard === ticket.heardAt) waiting.rust = settings;
  show(client, waiting);
  ticket.settle(settings !== undefined || ticket.change === undefined);
}

/** Shows a value that is still being chosen, without saving it. The next change by `owner` saves it. */
export function previewChange(client: QueryClient, owner: object, change: SettingChange) {
  const waiting = waitingOf(client);
  waiting.previews.set(owner, change);
  show(client, waiting);
}

/** Resolves once every change begun so far has been answered: `true` when all of them were saved. */
export async function whenSaved(client: QueryClient): Promise<boolean> {
  const answers = await Promise.all([...waitingOf(client).changes].map(({ saved }) => saved));
  return answers.every(Boolean);
}

/** What the settings look like once a change is applied. Rust applies the same change when saving. */
export function applyChange(settings: Settings, change: SettingChange): Settings {
  const { general, appearance, layout, advanced } = settings;
  if (change.generalOnStartup !== undefined) {
    return { ...settings, general: { ...general, onStartup: change.generalOnStartup } };
  }
  if (change.generalCheckForUpdates !== undefined) {
    return { ...settings, general: { ...general, checkForUpdates: change.generalCheckForUpdates } };
  }
  if (change.generalRegionalFormat !== undefined) {
    return {
      ...settings,
      general: { ...general, regionalFormat: change.generalRegionalFormat },
    };
  }
  if (change.appearanceFollowTextSize !== undefined) {
    return {
      ...settings,
      appearance: { ...appearance, followTextSize: change.appearanceFollowTextSize },
    };
  }
  if (change.appearanceTheme !== undefined) {
    return { ...settings, appearance: { ...appearance, theme: change.appearanceTheme } };
  }
  if (change.appearanceCornerRadius !== undefined) {
    return {
      ...settings,
      appearance: { ...appearance, cornerRadius: change.appearanceCornerRadius },
    };
  }
  if (change.appearanceZoom !== undefined) {
    return { ...settings, appearance: { ...appearance, zoom: change.appearanceZoom } };
  }
  if (change.appearanceCodeFontSize !== undefined) {
    return {
      ...settings,
      appearance: { ...appearance, codeFontSize: change.appearanceCodeFontSize },
    };
  }
  if (change.appearanceCodeLigatures !== undefined) {
    return {
      ...settings,
      appearance: { ...appearance, codeLigatures: change.appearanceCodeLigatures },
    };
  }
  if (change.appearanceReduceMotion !== undefined) {
    return {
      ...settings,
      appearance: { ...appearance, reduceMotion: change.appearanceReduceMotion },
    };
  }
  if (change.appearanceTranscriptView !== undefined) {
    return {
      ...settings,
      appearance: { ...appearance, transcriptView: change.appearanceTranscriptView },
    };
  }
  if (change.appearanceRowDetail !== undefined) {
    return {
      ...settings,
      appearance: { ...appearance, rowDetail: change.appearanceRowDetail },
    };
  }
  if (change.appearanceSmoothScrolling !== undefined) {
    return {
      ...settings,
      appearance: { ...appearance, smoothScrolling: change.appearanceSmoothScrolling },
    };
  }
  if (change.appearanceShowStatusBar !== undefined) {
    return {
      ...settings,
      appearance: { ...appearance, showStatusBar: change.appearanceShowStatusBar },
    };
  }
  if (change.layoutSidebarWidth !== undefined) {
    return { ...settings, layout: { ...layout, sidebarWidth: change.layoutSidebarWidth } };
  }
  if (change.layoutInspectorWidth !== undefined) {
    return { ...settings, layout: { ...layout, inspectorWidth: change.layoutInspectorWidth } };
  }
  if (change.notificationsDesktop !== undefined) {
    return {
      ...settings,
      notifications: { ...settings.notifications, desktop: change.notificationsDesktop },
    };
  }
  if (change.agentsShowUsageLimits !== undefined) {
    return {
      ...settings,
      agents: { ...settings.agents, showUsageLimits: change.agentsShowUsageLimits },
    };
  }
  if (change.agentsAllowBypassPermissions !== undefined) {
    return {
      ...settings,
      agents: { ...settings.agents, allowBypassPermissions: change.agentsAllowBypassPermissions },
    };
  }
  if (change.agentsKeepAwake !== undefined) {
    return { ...settings, agents: { ...settings.agents, keepAwake: change.agentsKeepAwake } };
  }
  if (change.advancedLogLevel !== undefined) {
    return { ...settings, advanced: { ...advanced, logLevel: change.advancedLogLevel } };
  }
  if (change.advancedDeveloperMode !== undefined) {
    return { ...settings, advanced: { ...advanced, developerMode: change.advancedDeveloperMode } };
  }
  return {
    ...settings,
    advanced: { ...advanced, hardwareAcceleration: change.advancedHardwareAcceleration },
  };
}
