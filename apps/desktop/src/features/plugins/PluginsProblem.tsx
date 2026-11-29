import { useTranslation } from "react-i18next";

import { ErrorNote } from "@/components/ErrorNote";
import type { AppError } from "@/ipc/bindings";

/**
 * Why the agent's plugins could not be read or changed (ADR 0053): what happened, what to do,
 * Claude Code's own words when it gave them, and the code. Without Claude Code, or with one too old
 * for plugins, this is all the page shows, and no command runs.
 */
export function PluginsProblem({ error }: { error: AppError }) {
  const { t } = useTranslation();
  const ownWords = error.code === "ARD-AGT-021" ? error.details : null;
  // Claude's own codes speak of sending a message; on this page, the step is to look again.
  const actionHere: Partial<Record<string, string>> = {
    "ARD-AGT-007": t("plugins.actions.notInstalled"),
    "ARD-AGT-010": t("plugins.actions.stopped"),
    "ARD-AGT-012": t("plugins.actions.npmWrapper"),
  };

  return (
    <ErrorNote
      error={error}
      action={actionHere[error.code]}
      ownWords={ownWords}
      className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-sm"
    />
  );
}
