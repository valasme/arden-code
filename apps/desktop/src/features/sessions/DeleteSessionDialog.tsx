import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DialogPresence } from "@/components/ui/dialog";
import type { AgentKind } from "@/ipc/bindings";
import { noSessions, sessionListQuery } from "@/ipc/queries";
import { useSessionDialogsStore } from "@/state/sessionDialogs";

import { findSession } from "./sessionList";
import { useDeleteSession } from "./useSessionActions";

function DeleteQuestion({
  sessionId,
  title,
  agent,
  fromRow,
  onClose,
}: {
  sessionId: string;
  title: string;
  agent: AgentKind;
  fromRow: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const deleteSession = useDeleteSession();

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("sessions.delete.title")}
      description={
        // Claude Code keeps the conversation in its own folder, which Arden Code leaves alone.
        agent === "claude"
          ? `${t("sessions.delete.description", { title })} ${t("sessions.delete.claude")}`
          : t("sessions.delete.description", { title })
      }
      confirmLabel={t("sessions.delete.confirm")}
      destructive
      // Once the session is deleted, the deleting says where the focus goes; when it could not
      // be, the focus goes back to what asked.
      onConfirm={() => deleteSession(sessionId, fromRow)}
    />
  );
}

/**
 * Asks before a session is deleted for good (ADR 0036). The focus starts on Cancel, and Esc
 * cancels; it goes back to what asked when nothing is deleted.
 */
export function DeleteSessionDialog() {
  const { t } = useTranslation();
  const deleting = useSessionDialogsStore((state) => state.deleting);
  const close = useSessionDialogsStore((state) => state.close);
  const { data: list = noSessions } = useQuery(sessionListQuery);
  const session = deleting === undefined ? undefined : findSession(list, deleting.sessionId);

  return (
    <DialogPresence>
      {session && deleting ? (
        <DeleteQuestion
          key={session.id}
          sessionId={session.id}
          title={session.title ?? t("sessions.untitled")}
          agent={session.agent}
          fromRow={deleting.fromRow}
          onClose={close}
        />
      ) : null}
    </DialogPresence>
  );
}
