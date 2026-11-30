import { Channel } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { commands, type SideAnswerEvent } from "@/ipc/bindings";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";
import { useSideQuestionsStore } from "@/state/sideQuestions";

/** What `/btw` does in a session (ADR 0075). */
export interface SideQuestionActions {
  /**
   * Asks a side question, with the session's earlier ones; with none, opens the overlay on the
   * latest answer. Answers whether it was asked, so that a question Rust refused stays in the box.
   */
  ask: (question: string) => true | Promise<boolean>;
  /** Closes the overlay, and stops an answer still coming. */
  close: () => void;
}

/** Asks and closes a session's side questions (ADR 0075). */
export function useSideQuestion(sessionId: string): SideQuestionActions {
  const { t } = useTranslation();

  const ask = (question: string): true | Promise<boolean> => {
    const sides = useSideQuestionsStore.getState();
    if (question === "") {
      if (!sides.reopen(sessionId)) toast.info(t("sessions.side.none"));
      return true;
    }
    const earlier = (sides.sessions[sessionId]?.questions ?? [])
      .filter((asked) => asked.status === "done")
      .map(({ question: asked, answer }) => ({ question: asked, answer }));
    const id = sides.begin(sessionId, question);
    const channel = new Channel<SideAnswerEvent>((event) => {
      const current = useSideQuestionsStore.getState();
      if (event.type === "text") current.addText(sessionId, id, event.text);
      else if (event.type === "finished") current.finish(sessionId, id);
      else current.fail(sessionId, id, { message: event.message, code: event.code });
    });
    return commands.askSideQuestion(sessionId, question, earlier, channel).then(
      () => true,
      (error: unknown) => {
        useSideQuestionsStore.getState().drop(sessionId, id);
        const appError = toAppError(error);
        if (appError.code === "ARD-AGT-033") toast.info(t("errors.ARD-AGT-033.action"));
        else showErrorToast(appError);
        return false;
      },
    );
  };

  const close = () => {
    const answering = useSideQuestionsStore.getState().close(sessionId);
    if (!answering) return;
    useSideQuestionsStore.getState().drop(sessionId, answering.id);
    commands.stopSideQuestion(sessionId).catch((error: unknown) => {
      showErrorToast(toAppError(error));
    });
  };

  return { ask, close };
}
