import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DialogPresence } from "@/components/ui/dialog";
import { commands, type Project, type SessionSummary } from "@/ipc/bindings";
import { noSessions, sessionListQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";
import { useDraftsStore } from "@/state/drafts";
import { useRepliesStore } from "@/state/replies";
import { useSessionDialogsStore } from "@/state/sessionDialogs";
import { useSideQuestionsStore } from "@/state/sideQuestions";

import { allSessions } from "./sessionList";

/** New session, which the focus goes to once the project and its … button are gone. */
function focusNewSession() {
  document.querySelector<HTMLElement>("[data-new-session]")?.focus();
}

function RemoveQuestion({
  project,
  sessions,
  onClose,
}: {
  project: Project;
  sessions: readonly SessionSummary[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const archived = sessions.filter((session) => session.archivedAt !== null).length;

  const remove = async () => {
    try {
      await commands.removeProject(project.id);
    } catch (error) {
      showErrorToast(toAppError(error));
      return;
    }
    // Its sessions are deleted with it, and their drafts and side questions with them.
    const gone = sessions.map((session) => session.id);
    useDraftsStore.getState().forget(gone);
    useSideQuestionsStore.getState().forget(gone);
    const open = useRepliesStore.getState().sessionId;
    if (sessions.some((session) => session.id === open)) {
      await navigate({ to: "/", replace: true });
    }
    await queryClient.invalidateQueries({ queryKey: sessionListQuery.queryKey });
    toast.success(t("projects.remove.done"));
    focusNewSession();
  };

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("projects.remove.title", { name: project.name })}
      description={`${
        archived > 0
          ? t("projects.remove.sessionsArchived", { count: sessions.length, archived })
          : t("projects.remove.sessions", { count: sessions.length })
      } ${t("projects.remove.kept")}`}
      confirmLabel={t("projects.remove.confirm")}
      destructive
      // Once the project is removed, the removing says where the focus goes; when it could not
      // be, the focus goes back to what asked.
      onConfirm={remove}
    />
  );
}

/**
 * Asks before a folder project is removed with all of its sessions (#72), saying how many go,
 * archived ones included. The focus starts on Cancel, and Esc cancels. Once removed, a session of
 * it that was open gives way to the welcome state, and the focus goes to New session.
 */
export function RemoveProjectDialog() {
  const projectId = useSessionDialogsStore((state) => state.removing);
  const close = useSessionDialogsStore((state) => state.close);
  const { data: list = noSessions } = useQuery(sessionListQuery);
  const project = list.projects.find((listing) => listing.project.id === projectId)?.project;

  return (
    <DialogPresence>
      {project && project.kind !== "playground" ? (
        <RemoveQuestion
          key={project.id}
          project={project}
          sessions={allSessions(list).filter((session) => session.projectId === project.id)}
          onClose={close}
        />
      ) : null}
    </DialogPresence>
  );
}
