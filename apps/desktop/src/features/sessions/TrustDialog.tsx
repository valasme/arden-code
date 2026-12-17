import { useRef } from "react";
import { useTranslation } from "react-i18next";

import { ConfirmDialog } from "@/components/ConfirmDialog";

/**
 * Asks whether the person trusts a folder before Claude first works in it (ADR 0039): Claude Code
 * runs a project's own hooks, MCP servers and environment without asking. `onAnswer` hears the
 * answer once; closing the dialog any other way is Cancel.
 */
export function TrustDialog({
  name,
  path,
  onAnswer,
}: {
  name: string;
  path: string;
  onAnswer: (trusted: boolean) => void;
}) {
  const { t } = useTranslation();
  const answered = useRef(false);
  const answer = (trusted: boolean) => {
    if (answered.current) return;
    answered.current = true;
    onAnswer(trusted);
  };

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) answer(false);
      }}
      title={t("sessions.trust.title", { name })}
      description={t("sessions.trust.description", { path })}
      confirmLabel={t("sessions.trust.confirm")}
      onConfirm={() => {
        answer(true);
      }}
    />
  );
}
