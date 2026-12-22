import { create } from "zustand";

import type { AgentKind, Effort, Model, PermissionMode } from "@/ipc/bindings";

/** Whose draft the welcome state's message box holds, beside the sessions', kept by their id. */
export const WELCOME_DRAFT = "welcome";

/**
 * What the welcome state's menus were set to. A menu the person has not touched is absent, and a
 * session started there takes what it would inherit (ADR 0041). A model or an effort of `null` is
 * Default, chosen.
 */
export interface WelcomeChoices {
  agent?: AgentKind;
  projectId?: string;
  model?: Model | null;
  effort?: Effort | null;
  permissionMode?: PermissionMode;
}

interface DraftsState {
  /** What is written in each message box and not sent yet. */
  texts: Partial<Record<string, string>>;
  /** The message boxes whose Ultrathink switch is on. */
  ultrathink: Partial<Record<string, boolean>>;
  welcomeChoices: WelcomeChoices;
  /**
   * The session just started from the welcome state, until its message box takes over from the one
   * there. That one holds the session's draft from then on, so what is written while the session
   * opens goes along.
   */
  starting: string | null;
  /** The session whose first message is on its way, from the welcome state that started it. */
  firstMessageFor: string | null;
  setText: (draft: string, text: string) => void;
  /**
   * Puts a message that was not sent back in its message box, before anything written since, so
   * neither is lost.
   */
  giveBack: (draft: string, message: string) => void;
  setUltrathink: (draft: string, on: boolean) => void;
  chooseOnWelcome: (choices: WelcomeChoices) => void;
  /** Forgets the welcome state's choices, once its message has started a session. */
  forgetWelcomeChoices: () => void;
  /** A session starts from the welcome state: what is written there is in its message box now. */
  startFromWelcome: (sessionId: string) => void;
  /** A session's message box is there, and took over from the welcome state's if it started there. */
  taken: (sessionId: string) => void;
  setFirstMessageFor: (sessionId: string | null) => void;
  /** Forgets the drafts of sessions that are gone for good, such as deleted ones. */
  forget: (drafts: readonly string[]) => void;
}

/** The entries with `draft`'s value, or without an entry for it when there is none to keep. */
function keeping<T>(
  entries: Partial<Record<string, T>>,
  draft: string,
  value: T | undefined,
): Partial<Record<string, T>> {
  const rest = Object.fromEntries(Object.entries(entries).filter(([key]) => key !== draft));
  return value === undefined ? rest : { ...rest, [draft]: value };
}

/**
 * What the person has written and chosen in a message box and not sent yet (ADR 0046): the welcome
 * state's text, menus and Ultrathink switch, and each session's text and switch. It outlives the
 * page that shows it, so leaving the welcome state or a session and coming back finds it as it
 * was, while Arden Code runs. An empty text and a switch that is off keep no entry.
 */
export const useDraftsStore = create<DraftsState>()((set) => ({
  texts: {},
  ultrathink: {},
  welcomeChoices: {},
  starting: null,
  firstMessageFor: null,
  setText: (draft, text) => {
    set((state) => ({ texts: keeping(state.texts, draft, text === "" ? undefined : text) }));
  },
  giveBack: (draft, message) => {
    set((state) => {
      const since = state.texts[draft] ?? "";
      const text = since === "" ? message : `${message}\n\n${since}`;
      return { texts: keeping(state.texts, draft, text) };
    });
  },
  setUltrathink: (draft, on) => {
    set((state) => ({ ultrathink: keeping(state.ultrathink, draft, on ? true : undefined) }));
  },
  chooseOnWelcome: (choices) => {
    set((state) => ({ welcomeChoices: { ...state.welcomeChoices, ...choices } }));
  },
  forgetWelcomeChoices: () => {
    set({ welcomeChoices: {} });
  },
  startFromWelcome: (sessionId) => {
    const handOver = <T>(entries: Partial<Record<string, T>>) =>
      keeping(keeping(entries, WELCOME_DRAFT, undefined), sessionId, entries[WELCOME_DRAFT]);
    set((state) => ({
      starting: sessionId,
      texts: handOver(state.texts),
      ultrathink: handOver(state.ultrathink),
    }));
  },
  taken: (sessionId) => {
    set((state) => (state.starting === sessionId ? { starting: null } : state));
  },
  setFirstMessageFor: (sessionId) => {
    set({ firstMessageFor: sessionId });
  },
  forget: (drafts) => {
    const gone = new Set(drafts);
    const left = <T>(entries: Partial<Record<string, T>>) =>
      Object.fromEntries(Object.entries(entries).filter(([draft]) => !gone.has(draft)));
    set((state) => ({ texts: left(state.texts), ultrathink: left(state.ultrathink) }));
  },
}));
