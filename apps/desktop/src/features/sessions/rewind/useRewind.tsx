import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { useCommands } from "@/features/commands/CommandsProvider";
import { changesQuery } from "@/features/changes/useChanges";
import { commands, type RewindPreview, type RewindScope, type Session } from "@/ipc/bindings";
import { sessionListQuery, sessionQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";
import { useDraftsStore } from "@/state/drafts";

import type { BackgroundWorkGate } from "../useBackgroundWorkGate";
import { RewindDialog, withFiles, withTurns } from "./RewindDialog";
import { RewindList } from "./RewindList";
import { firstLine } from "./rewindBlock";

const noTurns: Session["turns"] = [];

/** The failures of a rewind after which some of the files may be back. */
const filesMayHaveMoved: ReadonlySet<string> = new Set(["ARD-AGT-029", "ARD-AGT-044"]);

/**
 * Rewinding a Claude session (ADR 0071): the dialog for a message, opened from its menu or from
 * the list `/rewind` opens, with the dry run's answer. Once rewound, the message's text comes back
 * into the message box when the turns went, a notice says the turns stayed when only the files went
 * back, and the session and Changes are read again. A rewind of the turns first asks, through
 * `keepWork`, while background work runs (ADR 0077).
 */
export function useRewind(session: Session | undefined, keepWork: BackgroundWorkGate) {
  const { t } = useTranslation();
  const { run } = useCommands();
  const queryClient = useQueryClient();
  const [target, setTarget] = useState<string | undefined>(undefined);
  const [listOpen, setListOpen] = useState(false);
  const sessionId = session?.id ?? "";
  const turns = session?.turns ?? noTurns;
  const turn = turns.find((candidate) => candidate.id === target);

  const [preview, setPreview] = useState<RewindPreview | undefined>(undefined);
  // Which dry run the dialog waits for: an answer to one asked before, or after it closed, is late.
  const asked = useRef(0);

  // Each dialog runs the dry run again: the files can change at any moment. One that fails says why
  // in a notice, and the dialog goes.
  const rewindTo = useCallback(
    (turnId: string) => {
      asked.current += 1;
      const ask = asked.current;
      setTarget(turnId);
      setPreview(undefined);
      commands
        .previewRewind(sessionId, turnId)
        .then((answer) => {
          if (asked.current === ask) setPreview(answer);
        })
        .catch((error: unknown) => {
          if (asked.current !== ask) return;
          showErrorToast(toAppError(error));
          setTarget(undefined);
        });
    },
    [sessionId],
  );
  const closeDialog = () => {
    asked.current += 1;
    setTarget(undefined);
  };

  const openList = () => {
    // The message box sends nothing while a reply runs, and an archived session has none.
    if (turns.length === 0) toast.info(t("sessions.rewind.nothing"));
    else setListOpen(true);
  };

  const rewind = (turnId: string, scope: RewindScope) => {
    if (!session) return;
    const { id, projectId } = session;
    const go = () => {
      commands
        .rewindSession(id, turnId, scope)
        .then(async ({ prompt }) => {
          if (!withTurns(scope)) {
            toast.success(t("sessions.rewind.filesRewound"));
          } else {
            // What was written in the box and not sent stays, after the message that comes back.
            const drafts = useDraftsStore.getState();
            const draft = drafts.texts[id] ?? "";
            drafts.setText(id, draft.trim() === "" ? prompt : `${prompt}\n\n${draft}`);
            // The dialog closed as Rewind was clicked, before the answer: only now is it known
            // that the message went from the transcript and its text waits in the message box.
            run("messageBox.focus");
          }
          await queryClient.invalidateQueries({ queryKey: sessionQuery(id).queryKey });
          await queryClient.invalidateQueries({ queryKey: sessionListQuery.queryKey });
          if (withFiles(scope)) {
            await queryClient.invalidateQueries({ queryKey: changesQuery(projectId).queryKey });
          }
        })
        .catch(async (error: unknown) => {
          const appError = toAppError(error);
          showErrorToast(appError);
          // The files may have gone back though the rewind failed: the turns could not be cut
          // back after, or Claude Code did not say in time whether it put them back (#325).
          if (filesMayHaveMoved.has(appError.code)) {
            await queryClient.invalidateQueries({ queryKey: sessionQuery(id).queryKey });
            await queryClient.invalidateQueries({ queryKey: changesQuery(projectId).queryKey });
          }
        });
      return true;
    };
    // Taking back the turns starts the session's Claude Code again, which stops its background
    // work, so that asks first (ADR 0077); putting back the files keeps it.
    if (withTurns(scope)) void keepWork(go);
    else go();
  };

  const dialogs = (
    <>
      {listOpen ? (
        <RewindList
          turns={turns}
          onChoose={(turnId) => {
            setListOpen(false);
            rewindTo(turnId);
          }}
          onClose={() => {
            setListOpen(false);
          }}
        />
      ) : null}
      {turn ? (
        <RewindDialog
          key={turn.id}
          message={turn.prompt}
          preview={preview}
          nameOf={(turnId) => {
            const going = turns.find((candidate) => candidate.id === turnId);
            if (going?.origin.kind === "backgroundWork")
              return t("sessions.backgroundWork.finished");
            return going && firstLine(going.prompt);
          }}
          onRewind={(scope) => {
            rewind(turn.id, scope);
          }}
          onClose={closeDialog}
        />
      ) : null}
    </>
  );

  return { rewindTo, openList, dialogs };
}
