import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { commands } from "@/ipc/bindings";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";

/**
 * Does `go`, which would start the session's Claude Code again, at once or once the person said to
 * stop its background work; answers what `go` answered, or `false` when they kept it running.
 */
export type BackgroundWorkGate = (
  go: () => boolean | Promise<boolean>,
  nextMessage?: boolean,
) => Promise<boolean>;

/** What stops the work: Claude Code starting again, or the session being archived. */
type Stopping = "restart" | "archive";

/** A question waiting for the person, and how to say what they answered. */
interface Question {
  /** Which question it is, so that each is a dialog of its own. */
  id: number;
  count: number;
  stopping: Stopping;
  answer: (go: boolean) => void;
}

interface QuestionState {
  /** The question being asked, if one is. */
  question: Question | undefined;
  /** Asks whether to stop `count` pieces of work. One asked while another waits is answered no. */
  ask: (count: number, stopping: Stopping) => Promise<boolean>;
}

/** The one question about background work the window asks at a time, wherever it was asked from. */
let asked = 0;

const useQuestionStore = create<QuestionState>()((set, get) => ({
  question: undefined,
  ask: (count, stopping) =>
    new Promise<boolean>((resolve) => {
      if (get().question !== undefined) {
        resolve(false);
        return;
      }
      asked += 1;
      set({
        question: {
          id: asked,
          count,
          stopping,
          answer: (go) => {
            set({ question: undefined });
            resolve(go);
          },
        },
      });
    }),
}));

/**
 * Background work is not lost by accident (ADR 0077, ADR 0094). Does `go`, which would stop the
 * session's background work, such as `/restart` or archiving it, at once while none runs, and first
 * asks while some does: Continue does it, and Cancel answers `false`, so that a message or command
 * stays in the box. How much runs is asked of Rust each time, not read from what the page last
 * heard, and asked again after Continue: work started while the question waited is asked about
 * too, so Continue stops only what it said (#298). With `nextMessage`, it asks only when the
 * session's next message would start Claude Code again, after a change of model, effort or Bypass
 * permissions.
 */
export async function keepBackgroundWork(
  sessionId: string,
  go: () => boolean | Promise<boolean>,
  {
    nextMessage = false,
    stopping = "restart",
  }: { nextMessage?: boolean; stopping?: Stopping } = {},
): Promise<boolean> {
  let agreed = 0;
  for (;;) {
    let count: number;
    try {
      // oxlint-disable-next-line no-await-in-loop -- asked again only after the person answered
      count = await commands.liveBackgroundTasks(sessionId, nextMessage);
    } catch (error: unknown) {
      showErrorToast(toAppError(error));
      return false;
    }
    if (count <= agreed) return go();
    // oxlint-disable-next-line no-await-in-loop -- one question at a time
    if (!(await useQuestionStore.getState().ask(count, stopping))) return false;
    agreed = count;
  }
}

/** `keepBackgroundWork` for one session, for its page: `gate(go, nextMessage)`. */
export function useBackgroundWorkGate(sessionId: string): { gate: BackgroundWorkGate } {
  const gate = useCallback<BackgroundWorkGate>(
    (go, nextMessage = false) => keepBackgroundWork(sessionId, go, { nextMessage }),
    [sessionId],
  );
  return { gate };
}

/**
 * Says what starting Claude Code again, or archiving the session, stops (ADR 0077): Continue, or
 * Archive, answers `true`, Cancel `false`. `onAnswer` hears the answer once; closing the dialog any
 * other way is Cancel.
 */
function StopsBackgroundWorkDialog({
  count,
  stopping,
  onAnswer,
}: {
  count: number;
  stopping: Stopping;
  onAnswer: (go: boolean) => void;
}) {
  const { t } = useTranslation();
  const answered = useRef(false);
  // What had the focus, such as the message box, a folder's Remove or a menu's button, gets it back:
  // the dialog has no trigger of its own.
  const [returnFocusTo] = useState(() => document.activeElement);
  const answer = (go: boolean) => {
    if (answered.current) return;
    answered.current = true;
    onAnswer(go);
  };
  const texts =
    stopping === "archive"
      ? {
          title: t("sessions.backgroundWork.archives.title"),
          confirm: t("sessions.backgroundWork.archives.confirm"),
        }
      : {
          title: t("sessions.backgroundWork.stops.title"),
          confirm: t("sessions.backgroundWork.stops.confirm"),
        };

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) answer(false);
      }}
      title={texts.title}
      description={t("sessions.backgroundWork.stops.description", { count })}
      confirmLabel={texts.confirm}
      onConfirm={() => {
        answer(true);
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        if (returnFocusTo instanceof HTMLElement && returnFocusTo.isConnected) {
          returnFocusTo.focus();
        }
      }}
    />
  );
}

/** Draws the question `keepBackgroundWork` asks, once, for the whole window. */
export function BackgroundWorkQuestion() {
  const question = useQuestionStore((state) => state.question);
  if (!question) return null;
  return (
    // A new question is a new dialog, with the focus it found.
    <StopsBackgroundWorkDialog
      key={question.id}
      count={question.count}
      stopping={question.stopping}
      onAnswer={question.answer}
    />
  );
}
