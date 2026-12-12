import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { commands, type Project } from "@/ipc/bindings";
import { sessionListQuery, sessionQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";
import { type FolderRequest, useFolderRequestsStore } from "@/state/folderRequests";

import type { ReplyState } from "./replyState";
import { keepBackgroundWork } from "./useBackgroundWorkGate";
import { useTrustGate } from "./useTrustGate";

/** Why a session's folders cannot change now: it is archived, or a reply runs or waits. */
export type FoldersBlocked = "archived" | Exclude<ReplyState, null>;

/**
 * Why a session's folders cannot change now, or nothing when they can (ADR 0074): the one rule for
 * every way to change them, which Rust checks again as it changes them (#298).
 */
export function foldersBlocked(archived: boolean, reply: ReplyState): FoldersBlocked | null {
  return archived ? "archived" : reply;
}

/** Reads a session again, and the sidebar's list, which a folder opened as a project joins. */
function useRefresh() {
  const queryClient = useQueryClient();
  return async (sessionId: string) => {
    await queryClient.invalidateQueries({ queryKey: sessionQuery(sessionId).queryKey });
    await queryClient.invalidateQueries({ queryKey: sessionListQuery.queryKey });
  };
}

/**
 * Answers the requests to change a session's folders, from wherever they are asked (ADR 0074): a
 * folder typed, from the session's project folder when the path is relative, or chosen in the
 * folder dialog when none is typed. A folder the person has not trusted asks first. The change
 * applies from the next message, as a notice says; what went wrong is said in a notice too. Drawn
 * once, for the whole window, as the trust dialog it may show.
 */
export function SessionFolders() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const refresh = useRefresh();
  const { ask, dialog } = useTrustGate();
  const request = useFolderRequestsStore((state) => state.request);
  const done = useFolderRequestsStore((state) => state.done);
  /** The request being answered, so it is answered once. */
  const answering = useRef<FolderRequest | undefined>(undefined);

  useEffect(() => {
    if (request === undefined || answering.current === request) return;
    answering.current = request;
    const { sessionId, kind, typed } = request;

    /** The project a typed folder is, or the one chosen in the dialog; nothing when cancelled. */
    const folderOf = async (): Promise<Project | null> => {
      if (typed === "") return commands.pickFolder();
      const session = await queryClient.fetchQuery(sessionQuery(sessionId));
      return commands.resolveFolder(session.projectId, typed);
    };

    const change = async (): Promise<boolean> => {
      try {
        const project = await folderOf();
        if (project === null) return false;
        if (!project.trusted && !(await ask(project))) return false;
        if (kind === "add") {
          const added = await commands.addFolder(sessionId, project.id);
          await refresh(sessionId);
          if (added) toast.success(t("sessions.folders.added", { folder: project.path }));
          else toast.info(t("sessions.folders.alreadyAdded", { folder: project.path }));
          return true;
        }
        const moved = await commands.moveToFolder(sessionId, project.id);
        await refresh(sessionId);
        const name = project.kind === "playground" ? t("sessions.playground") : project.name;
        if (moved) toast.success(t("sessions.folders.moved", { project: name }));
        else toast.info(t("sessions.folders.alreadyThere", { project: name }));
        return true;
      } catch (error) {
        showErrorToast(toAppError(error));
        return false;
      }
    };

    // Changing the folders ends the session's Claude Code, which stops its background work, so it
    // asks first, before a folder is chosen, wherever the change was asked from (ADR 0077, #298).
    void keepBackgroundWork(sessionId, change).then((made) => {
      answering.current = undefined;
      done(request);
      request.settle(made);
    });
  }, [request, ask, done, queryClient, refresh, t]);

  return dialog;
}

/**
 * Takes an added folder away from a session, by its full path (ADR 0074), and answers whether it
 * did. It says itself what went wrong, so it never fails.
 */
export function useRemoveFolder() {
  const { t } = useTranslation();
  const refresh = useRefresh();

  // Removing a folder ends the session's Claude Code, which stops its background work.
  return (sessionId: string, folder: string) =>
    keepBackgroundWork(sessionId, async () => {
      try {
        const removed = await commands.removeFolder(sessionId, folder);
        await refresh(sessionId);
        if (removed) toast.success(t("sessions.folders.removed", { folder }));
        else toast.info(t("sessions.folders.alreadyRemoved", { folder }));
        return true;
      } catch (error) {
        showErrorToast(toAppError(error));
        return false;
      }
    });
}
