import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { commands } from "@/ipc/bindings";
import { backgroundWorkQuery } from "@/ipc/queries";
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

/** A question waiting for the person, and how to say what they answered. */
interface Waiting {
  count: number;
  answer: (go: boolean) => void;
}

/**
 * Says what starting Claude Code again stops (ADR 0077): Continue answers `true`, Cancel `false`.
 * `onAnswer` hears the answer once; closing the dialog any other way is Cancel.
 */
function StopsBackgroundWorkDialog({
  count,
  onAnswer,
}: {
  count: number;
  onAnswer: (go: boolean) => void;
}) {
  const { t } = useTranslation();
  const answered = useRef(false);
  // What had the focus, such as the message box or a folder's Remove, gets it back: the dialog has
  // no trigger of its own.
  const [returnFocusTo] = useState(() => document.activeElement);
  const answer = (go: boolean) => {
    if (answered.current) return;
    answered.current = true;
    onAnswer(go);
  };

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) answer(false);
      }}
      title={t("sessions.backgroundWork.stops.title")}
      description={t("sessions.backgroundWork.stops.description", { count })}
      confirmLabel={t("sessions.backgroundWork.stops.confirm")}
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

/**
 * Background work is not lost by accident (ADR 0077). `gate` does what would start the session's
 * Claude Code again, such as `/restart`, at once while no background work runs in it, and first
 * asks while some does: Continue does it, and Cancel answers `false`, so that a message or command
 * stays in the box. With `nextMessage`, it asks only when the session's next message would start
 * Claude Code again, after a change of model, effort or Bypass permissions. `dialog` draws the
 * question.
 */
export function useBackgroundWorkGate(sessionId: string): {
  gate: BackgroundWorkGate;
  dialog: ReactNode;
} {
  const queryClient = useQueryClient();
  const [waiting, setWaiting] = useState<Waiting | null>(null);

  const gate = useCallback(
    async (go: () => boolean | Promise<boolean>, nextMessage = false) => {
      // Rust tells each change of the work, so what the page holds says when none runs.
      const known = queryClient.getQueryData(backgroundWorkQuery(sessionId).queryKey);
      if (known?.running.length === 0) return go();
      let count: number;
      try {
        count = await commands.liveBackgroundTasks(sessionId, nextMessage);
      } catch (error: unknown) {
        showErrorToast(toAppError(error));
        return false;
      }
      if (count === 0) return go();
      const going = await new Promise<boolean>((answer) => {
        setWaiting({ count, answer });
      });
      return going ? go() : false;
    },
    [sessionId, queryClient],
  );

  const dialog = waiting ? (
    <StopsBackgroundWorkDialog
      count={waiting.count}
      onAnswer={(go) => {
        setWaiting(null);
        waiting.answer(go);
      }}
    />
  ) : null;

  return { gate, dialog };
}
