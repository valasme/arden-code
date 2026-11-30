import { create } from "zustand";

import type { ErrorCode } from "@/ipc/bindings";

/** A side question of a session and its answer, as far as it has come (ADR 0075). */
export interface SideQuestion {
  id: number;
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
  /** Adds a piece of the answer. */
  addText: (sessionId: string, id: number, text: string) => void;
  finish: (sessionId: string, id: number) => void;
  fail: (sessionId: string, id: number, failure: SideQuestion["failure"]) => void;
  /** Drops a side question, as when it was refused or stopped. */
  drop: (sessionId: string, id: number) => void;
  /** Opens the overlay on the latest side question. Answers whether there is one. */
  reopen: (sessionId: string) => boolean;
  /** Closes the overlay. Answers the side question still being answered, if any. */
  close: (sessionId: string) => SideQuestion | null;
  /** Shows an earlier or a later side question. */
  step: (sessionId: string, by: number) => void;
  /** Forgets every side question but the one shown. */
  clear: (sessionId: string) => void;
}

/**
 * The side questions of each session, kept in memory while Arden Code runs (ADR 0075). They are
 * never saved, as Claude Code keeps them in its terminal only.
 */
export const useSideQuestionsStore = create<SideQuestionsState>()((set, get) => {
  const of = (sessionId: string) => get().sessions[sessionId] ?? none;
  const put = (sessionId: string, next: SessionSideQuestions) => {
    set((state) => ({ sessions: { ...state.sessions, [sessionId]: next } }));
  };
  const change = (
    sessionId: string,
    id: number,
    update: (question: SideQuestion) => SideQuestion,
  ) => {
    const current = of(sessionId);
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
        { id, question, answer: "", status: "answering" as const, failure: null },
      ];
      put(sessionId, { questions, shown: questions.length - 1, open: true });
      return id;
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
      const current = of(sessionId);
      const questions = current.questions.filter((question) => question.id !== id);
      put(sessionId, {
        questions,
        shown: Math.max(0, questions.length - 1),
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
      const current = of(sessionId);
      put(sessionId, { ...current, open: false });
      return current.questions.find((question) => question.status === "answering") ?? null;
    },
    step: (sessionId, by) => {
      const current = of(sessionId);
      const shown = Math.min(Math.max(current.shown + by, 0), current.questions.length - 1);
      put(sessionId, { ...current, shown });
    },
    clear: (sessionId) => {
      const current = of(sessionId);
      const kept = current.questions[current.shown];
      put(sessionId, { questions: kept ? [kept] : [], shown: 0, open: current.open });
    },
  };
});

/** A session's side questions. */
export function useSessionSideQuestions(sessionId: string): SessionSideQuestions {
  return useSideQuestionsStore((state) => state.sessions[sessionId] ?? none);
}
