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

import { RewindDialog, withFiles, withTurns } from "./RewindDialog";
import { RewindList } from "./RewindList";

const noTurns: Session["turns"] = [];

/**
 * Rewinding a Claude session (ADR 0071): the dialog for a message, opened from its menu or from
 * the list `/rewind` opens, with the dry run's answer. Once rewound, the message's text comes back
 * into the message box when the turns went, a notice says the turns stayed when only the files went
 * back, and the session and Changes are read again.
 */
export function useRewind(session: Session | undefined) {
  const { t } = useTranslation();
  const { run } = useCommands();
  const queryClient = useQueryClient();
  const [target, setTarget] = useState<string | undefined>(undefined);
  const [listOpen, setListOpen] = useState(false);
  // Read as the dialog goes away, which happens in the same moment as the click that confirms.
  const rewoundTurns = useRef(false);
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
    rewoundTurns.current = withTurns(scope);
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
        }
        await queryClient.invalidateQueries({ queryKey: sessionQuery(id).queryKey });
        await queryClient.invalidateQueries({ queryKey: sessionListQuery.queryKey });
        if (withFiles(scope)) {
          await queryClient.invalidateQueries({ queryKey: changesQuery(projectId).queryKey });
        }
      })
      .catch((error: unknown) => {
        showErrorToast(toAppError(error));
      });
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
          promptOf={(turnId) => turns.find((candidate) => candidate.id === turnId)?.prompt}
          onRewind={(scope) => {
            rewind(turn.id, scope);
          }}
          onClose={closeDialog}
          onCloseAutoFocus={(event) => {
            if (!rewoundTurns.current) return;
            rewoundTurns.current = false;
            // The message goes from the transcript, and its text waits in the message box.
            event.preventDefault();
            run("messageBox.focus");
          }}
        />
      ) : null}
    </>
  );

  return { rewindTo, openList, dialogs };
}
