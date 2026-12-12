import { create } from "zustand";

import type { ErrorCode } from "@/ipc/bindings";

/** A side question of a session and its answer, as far as it has come (ADR 0075). */
export interface SideQuestion {
  id: number;
  /** The number Rust gave it, which stops it, once Rust has said. */
  number: number | null;
  question: string;
  answer: string;
  status: "answering" | "done" | "failed";
  /** Why the agent could not answer, when it could not. */
  failure: { message: string; code: ErrorCode | null } | null;
}

/** A session's side questions, oldest first, and the overlay that shows one of them. */
export interface SessionSideQuestions {
  questions: SideQuestion[];
  /** The position of the one the overlay shows. */
  shown: number;
  open: boolean;
}

const none: SessionSideQuestions = { questions: [], shown: 0, open: false };

interface SideQuestionsState {
  sessions: Record<string, SessionSideQuestions>;
  lastId: number;
  /**
   * Starts a side question and opens the overlay on it. One not answered yet is dropped: the new
   * one takes its place. Answers its id.
   */
  begin: (sessionId: string, question: string) => number;
  /** Keeps the number Rust gave a side question. */
  numbered: (sessionId: string, id: number, number: number) => void;
  /** Adds a piece of the answer. */
  addText: (sessionId: string, id: number, text: string) => void;
  finish: (sessionId: string, id: number) => void;
  fail: (sessionId: string, id: number, failure: SideQuestion["failure"]) => void;
  /**
   * Drops a side question, as when it was refused or stopped. The overlay goes on showing the one it
   * showed, unless that is the one dropped.
   */
  drop: (sessionId: string, id: number) => void;
  /** Opens the overlay on the latest side question. Answers whether there is one. */
  reopen: (sessionId: string) => boolean;
  /** Closes the overlay. Answers the side question still being answered, if any. */
  close: (sessionId: string) => SideQuestion | null;
  /** Shows an earlier or a later side question. */
  step: (sessionId: string, by: number) => void;
  /** Forgets the side questions before the one shown. */
  clear: (sessionId: string) => void;
  /** Forgets a session's side questions, as when it is deleted. */
  forget: (sessionIds: readonly string[]) => void;
}

/** The newest answered side questions, oldest first, as a new one carries them (ADR 0075). */
export const EARLIER_SIDE_QUESTIONS = 20;

/**
 * The side questions of each session, kept in memory while Arden Code runs (ADR 0075). They are
 * never saved, as Claude Code keeps them in its terminal only.
 */
export const useSideQuestionsStore = create<SideQuestionsState>()((set, get) => {
  const of = (sessionId: string) => get().sessions[sessionId] ?? none;
  const put = (sessionId: string, next: SessionSideQuestions) => {
    set((state) => ({ sessions: { ...state.sessions, [sessionId]: next } }));
  };
  // A side question no longer kept, dropped or forgotten, changes nothing: its answer may come late.
  const change = (
    sessionId: string,
    id: number,
    update: (question: SideQuestion) => SideQuestion,
  ) => {
    const current = get().sessions[sessionId];
    if (!current?.questions.some((question) => question.id === id)) return;
    put(sessionId, {
      ...current,
      questions: current.questions.map((question) =>
        question.id === id ? update(question) : question,
      ),
    });
  };
  return {
    sessions: {},
    lastId: 0,
    begin: (sessionId, question) => {
      const id = get().lastId + 1;
      set({ lastId: id });
      const kept = of(sessionId).questions.filter((earlier) => earlier.status !== "answering");
      const questions = [
        ...kept,
        { id, number: null, question, answer: "", status: "answering" as const, failure: null },
      ];
      put(sessionId, { questions, shown: questions.length - 1, open: true });
      return id;
    },
    numbered: (sessionId, id, number) => {
      change(sessionId, id, (question) => ({ ...question, number }));
    },
    addText: (sessionId, id, text) => {
      change(sessionId, id, (question) => ({ ...question, answer: question.answer + text }));
    },
    finish: (sessionId, id) => {
      change(sessionId, id, (question) => ({ ...question, status: "done" }));
    },
    fail: (sessionId, id, failure) => {
      change(sessionId, id, (question) => ({ ...question, status: "failed", failure }));
    },
    drop: (sessionId, id) => {
      const current = get().sessions[sessionId];
      if (!current?.questions.some((question) => question.id === id)) return;
      const shownId = current.questions[current.shown]?.id;
      const questions = current.questions.filter((question) => question.id !== id);
      const stays = questions.findIndex((question) => question.id === shownId);
      put(sessionId, {
        questions,
        shown: stays === -1 ? Math.max(0, questions.length - 1) : stays,
        open: current.open && questions.length > 0,
      });
    },
    reopen: (sessionId) => {
      const current = of(sessionId);
      if (current.questions.length === 0) return false;
      put(sessionId, { ...current, shown: current.questions.length - 1, open: true });
      return true;
    },
    close: (sessionId) => {
      const current = get().sessions[sessionId];
      if (!current) return null;
      put(sessionId, { ...current, open: false });
      return current.questions.find((question) => question.status === "answering") ?? null;
    },
    step: (sessionId, by) => {
      const current = of(sessionId);
      const shown = Math.min(Math.max(current.shown + by, 0), current.questions.length - 1);
      put(sessionId, { ...current, shown });
    },
    clear: (sessionId) => {
      // The one still being answered is always the newest, so it stays, and goes on.
      const current = of(sessionId);
      put(sessionId, { ...current, questions: current.questions.slice(current.shown), shown: 0 });
    },
    forget: (sessionIds) => {
      set((state) => ({
        sessions: Object.fromEntries(
          Object.entries(state.sessions).filter(([sessionId]) => !sessionIds.includes(sessionId)),
        ),
      }));
    },
  };
});

/** A session's side questions. */
export function useSessionSideQuestions(sessionId: string): SessionSideQuestions {
  return useSideQuestionsStore((state) => state.sessions[sessionId] ?? none);
}
