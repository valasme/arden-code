import { ChevronLeftIcon, ChevronRightIcon, CopyIcon, XIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { writeClipboard } from "@/features/contextMenu/clipboard";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";
import { useSessionSideQuestions, useSideQuestionsStore } from "@/state/sideQuestions";

import { readable } from "./announce";
import { ErrorItem } from "./items/ErrorItem";
import { MarkdownText } from "./items/MarkdownText";

/** Whether an overlay other than this one is open, which Esc closes first. */
function otherOverlayOpen(own: HTMLElement | null): boolean {
  return [
    ...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"]'),
  ].some((overlay) => overlay !== own);
}

/**
 * A session's side questions (ADR 0075): the question and its answer as it streams, above the
 * message box, with the earlier ones a step away. Nothing in it enters the session. It holds no
 * focus, so the message box stays where the person types; Esc closes it wherever the focus is.
 */
export function SideQuestionOverlay({
  sessionId,
  onClose,
}: {
  sessionId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { questions, shown, open } = useSessionSideQuestions(sessionId);
  const step = useSideQuestionsStore((state) => state.step);
  const clear = useSideQuestionsStore((state) => state.clear);
  const titleId = useId();
  const [element, setElement] = useState<HTMLElement | null>(null);
  const current = questions[shown];

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || otherOverlayOpen(element)) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose, element]);

  if (!open || !current) return null;

  // A screen reader hears the answer once it is complete: the text on the screen changes with every
  // word, and is not a live region.
  const said =
    current.status === "done" ? t("sessions.side.said", { answer: readable(current.answer) }) : "";

  const copy = () => {
    writeClipboard(current.answer)
      .then(() => toast.success(t("sessions.side.copied")))
      .catch((error: unknown) => {
        showErrorToast(toAppError(error));
      });
  };

  return (
    <div className="shrink-0 px-6 pb-2">
      <section
        ref={setElement}
        role="dialog"
        aria-labelledby={titleId}
        className="mx-auto flex max-h-[40vh] max-w-[45rem] flex-col rounded-xl border border-border bg-popover text-popover-foreground shadow-md"
      >
        <header className="flex items-start gap-2 border-b border-border px-3 py-2">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="text-xs font-medium text-muted-foreground">
              {t("sessions.side.title")}
            </h2>
            <p className="text-sm break-words">{current.question}</p>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("sessions.side.close")}
            title={t("sessions.side.close")}
            onClick={onClose}
          >
            <XIcon aria-hidden strokeWidth={1.5} />
          </Button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2 text-sm">
          {current.status === "failed" && current.failure ? (
            <ErrorItem message={current.failure.message} code={current.failure.code} />
          ) : current.answer === "" ? (
            <p className="text-muted-foreground">{t("sessions.side.answering")}</p>
          ) : (
            <MarkdownText text={current.answer} streaming={current.status === "answering"} />
          )}
        </div>
        <footer className="flex items-center gap-1 border-t border-border px-2 py-1.5 text-xs text-muted-foreground">
          {questions.length > 1 ? (
            <>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t("sessions.side.earlier")}
                title={t("sessions.side.earlier")}
                disabled={shown === 0}
                onClick={() => {
                  step(sessionId, -1);
                }}
              >
                <ChevronLeftIcon aria-hidden strokeWidth={1.5} />
              </Button>
              <span>{t("sessions.side.position", { at: shown + 1, of: questions.length })}</span>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t("sessions.side.later")}
                title={t("sessions.side.later")}
                disabled={shown === questions.length - 1}
                onClick={() => {
                  step(sessionId, 1);
                }}
              >
                <ChevronRightIcon aria-hidden strokeWidth={1.5} />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  clear(sessionId);
                }}
              >
                {t("sessions.side.clear")}
              </Button>
            </>
          ) : null}
          <span className="flex-1" />
          <Button variant="ghost" size="sm" disabled={current.answer === ""} onClick={copy}>
            <CopyIcon aria-hidden strokeWidth={1.5} />
            {t("sessions.side.copy")}
          </Button>
        </footer>
        <p aria-live="polite" className="sr-only">
          {said}
        </p>
      </section>
    </div>
  );
}
