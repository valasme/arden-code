import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { commands, type SessionSummary } from "@/ipc/bindings";
import { noSessions, sessionListQuery, sessionQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";
import { useDraftsStore } from "@/state/drafts";
import { useFolderRequestsStore } from "@/state/folderRequests";
import { useRepliesStore } from "@/state/replies";
import { useRowFocusStore } from "@/state/rowFocus";
import { useSessionDialogsStore } from "@/state/sessionDialogs";
import { useSideQuestionsStore } from "@/state/sideQuestions";

import { findSession } from "./sessionList";
import { keepBackgroundWork } from "./useBackgroundWorkGate";
import { useCopySession } from "./useCopySession";

/** What can be done to a session from its menu (ADR 0036). */
export type SessionAction =
  | "link"
  | "copy"
  | "addFolder"
  | "moveFolder"
  | "rename"
  | "pin"
  | "unpin"
  | "archive"
  | "unarchive"
  | "delete";

/**
 * The actions that apply to a session now, in the order its menu lists them. An archived session
 * can only start a linked session or a copy, be unarchived or be deleted. Only a Claude session can
 * be copied (ADR 0076) or have added folders (ADR 0074).
 */
export function actionsFor(session: SessionSummary): SessionAction[] {
  const claude = session.agent === "claude";
  if (session.archivedAt !== null) {
    return ["link", ...(claude ? (["copy"] as const) : []), "unarchive", "delete"];
  }
  return [
    "link",
    ...(claude ? (["copy", "addFolder", "moveFolder"] as const) : []),
    "rename",
    session.pinned ? "unpin" : "pin",
    "archive",
    "delete",
  ];
}

/**
 * The session whose row in the sidebar comes after this one's, or else before it. A row fading out
 * of a list, such as the old place of a session that was pinned, is passed over (F-293).
 */
function neighborOf(sessionId: string): string | undefined {
  const rows = [
    ...document.querySelectorAll<HTMLElement>("[data-area=sidebar] [data-session-id]"),
  ].filter((row) => row.closest("[inert]") === null);
  const at = rows.findIndex((row) => row.dataset["sessionId"] === sessionId);
  if (at === -1) return undefined;
  return (rows[at + 1] ?? rows[at - 1])?.dataset["sessionId"];
}

type FocusRow = ReturnType<typeof useRowFocusStore.getState>["focusRow"];

/**
 * Gives the focus to the row that stood next to a row that left the sidebar's lists, once the list
 * has changed, or to New session when there is none (ADR 0036).
 */
function focusNeighbor(queryClient: QueryClient, focusRow: FocusRow, neighbor: string | undefined) {
  const list = queryClient.getQueryData(sessionListQuery.queryKey) ?? noSessions;
  const next = neighbor === undefined ? undefined : findSession(list, neighbor);
  if (next && next.archivedAt === null) focusRow({ sessionId: next.id, pinned: next.pinned });
  else document.querySelector<HTMLElement>("[data-new-session]")?.focus();
}

/**
 * Brings the session's own copy in step with the list Rust gave, in place: reading it again could
 * repeat a reply that is still streaming (ADR 0016).
 */
function updateFromList(queryClient: QueryClient, sessionId: string) {
  const list = queryClient.getQueryData(sessionListQuery.queryKey) ?? noSessions;
  const summary = findSession(list, sessionId);
  if (!summary) return;
  queryClient.setQueryData(
    sessionQuery(sessionId).queryKey,
    (session) => session && { ...session, pinned: summary.pinned, archivedAt: summary.archivedAt },
  );
}

/**
 * Runs an action of a session's menu on a session. `fromRow` says it was chosen on the session's row
 * in the sidebar, which keeps the focus when the action moves the row or takes it away.
 */
export function useSessionActions(): (
  action: SessionAction,
  sessionId: string,
  fromRow?: boolean,
) => void {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const rename = useSessionDialogsStore((state) => state.rename);
  const askToDelete = useSessionDialogsStore((state) => state.askToDelete);
  const focusRow = useRowFocusStore((state) => state.focusRow);
  const copySession = useCopySession();

  return useCallback(
    (action, sessionId, fromRow = false) => {
      const failed = (error: unknown) => {
        showErrorToast(toAppError(error));
      };

      // A new, empty session that keeps a link back to this one, opened ready to be written in.
      const startLinked = async () => {
        const linked = await commands.createLinkedSession(sessionId);
        await queryClient.invalidateQueries({ queryKey: sessionListQuery.queryKey });
        await navigate({ to: "/session/$id", params: { id: linked.id } });
      };

      const setPinned = async (pinned: boolean) => {
        await commands.setSessionPinned(sessionId, pinned);
        await queryClient.invalidateQueries({ queryKey: sessionListQuery.queryKey });
        updateFromList(queryClient, sessionId);
        if (fromRow) focusRow({ sessionId, pinned });
      };

      // Undo puts the session back where it was, pinned in its place if it was (ADR 0094).
      const undoArchive = async () => {
        await commands.undoArchiveSession(sessionId);
        await queryClient.invalidateQueries({ queryKey: sessionListQuery.queryKey });
        updateFromList(queryClient, sessionId);
      };

      const setArchived = async (archived: boolean, onRow: boolean) => {
        const neighbor = onRow && archived ? neighborOf(sessionId) : undefined;
        await commands.setSessionArchived(sessionId, archived);
        await queryClient.invalidateQueries({ queryKey: sessionListQuery.queryKey });
        updateFromList(queryClient, sessionId);
        if (onRow && archived) focusNeighbor(queryClient, focusRow, neighbor);
        if (archived) {
          // Archiving takes the session out of sight: the notice says where it went, and can undo it.
          toast.success(t("sessions.archived.done"), {
            action: {
              label: t("sessions.archived.undo"),
              onClick: () => {
                undoArchive().catch(failed);
              },
            },
          });
        }
      };

      switch (action) {
        case "link": {
          startLinked().catch(failed);
          break;
        }
        case "copy": {
          // As /branch with no name: the copy opens (ADR 0076).
          void copySession(sessionId, { open: true });
          break;
        }
        case "addFolder": {
          // The folder dialog, then the trust question, as for /add-dir with no path (ADR 0074).
          void useFolderRequestsStore.getState().ask({ sessionId, kind: "add", typed: "" });
          break;
        }
        case "moveFolder": {
          // As /cd with no path (ADR 0074).
          void useFolderRequestsStore.getState().ask({ sessionId, kind: "move", typed: "" });
          break;
        }
        case "rename": {
          rename(sessionId);
          break;
        }
        case "pin":
        case "unpin": {
          setPinned(action === "pin").catch(failed);
          break;
        }
        case "archive": {
          // Archiving ends the session's agent, which stops its background work, so it asks first
          // while some runs (ADR 0094).
          keepBackgroundWork(sessionId, () => setArchived(true, fromRow).then(() => true), {
            stopping: "archive",
          }).catch(failed);
          break;
        }
        case "unarchive": {
          setArchived(false, fromRow).catch(failed);
          break;
        }
        case "delete": {
          askToDelete({ sessionId, fromRow });
          break;
        }
      }
    },
    [t, queryClient, navigate, rename, askToDelete, focusRow, copySession],
  );
}

/**
 * Deletes a session the person has confirmed deleting (ADR 0036). The open session gives way to the
 * welcome state; a session deleted on its row gives the focus to the next row, or else the one
 * before, or else New session.
 */
export function useDeleteSession(): (sessionId: string, fromRow: boolean) => Promise<void> {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const focusRow = useRowFocusStore((state) => state.focusRow);

  return useCallback(
    async (sessionId, fromRow) => {
      const neighbor = fromRow ? neighborOf(sessionId) : undefined;
      try {
        await commands.deleteSession(sessionId);
      } catch (error) {
        showErrorToast(toAppError(error));
        return;
      }
      // The session view goes before the session's copy, which it would otherwise read again.
      if (useRepliesStore.getState().sessionId === sessionId) {
        await navigate({ to: "/", replace: true });
      }
      queryClient.removeQueries({ queryKey: sessionQuery(sessionId).queryKey });
      useDraftsStore.getState().forget([sessionId]);
      useSideQuestionsStore.getState().forget([sessionId]);
      await queryClient.invalidateQueries({ queryKey: sessionListQuery.queryKey });
      if (fromRow) focusNeighbor(queryClient, focusRow, neighbor);
      toast.success(t("sessions.deleted"));
    },
    [t, queryClient, navigate, focusRow],
  );
}
