import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { commands } from "@/ipc/bindings";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";

import { ActionRow } from "./ActionRow";
import { beginChange, endChange } from "./changes";
import { SettingsList } from "./SettingsList";

function report(error: unknown) {
  showErrorToast(toAppError(error));
}

function openSettingsFile() {
  commands.openSettingsFile().catch(report);
}

function resetArdenCode() {
  commands.resetApp().catch(report);
}

function openLogsFolder() {
  commands.openLogsFolder().catch(report);
}

/** How long a file dialog may take to open before its row says it is waiting for it. */
const SLOW_MS = 400;

/** The actions that open a file dialog of the system's. */
type FileAction = "export-diagnostics" | "export-settings" | "import-settings";

/**
 * Each file dialog opens once at a time (#324): its button does nothing until it is answered, and
 * says it waits for it when it is slow to come. The others stay free.
 */
function useFileDialogs() {
  const [waiting, setWaiting] = useState<ReadonlySet<FileAction>>(new Set());
  const [slow, setSlow] = useState<ReadonlySet<FileAction>>(new Set());
  // Read at once, so a second click before the page draws again opens nothing.
  const open = useRef(new Set<FileAction>());
  const timers = useRef(new Map<FileAction, number>());
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) window.clearTimeout(timer);
    };
  }, []);

  const change = (set: ReadonlySet<FileAction>, action: FileAction, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(action);
    else next.delete(action);
    return next;
  };

  const run = (action: FileAction, ask: () => Promise<unknown>) => {
    if (open.current.has(action)) return;
    open.current.add(action);
    setWaiting((set) => change(set, action, true));
    timers.current.set(
      action,
      window.setTimeout(() => {
        setSlow((set) => change(set, action, true));
      }, SLOW_MS),
    );
    void ask().finally(() => {
      open.current.delete(action);
      window.clearTimeout(timers.current.get(action));
      timers.current.delete(action);
      setWaiting((set) => change(set, action, false));
      setSlow((set) => change(set, action, false));
    });
  };

  return {
    run,
    waiting: (action: FileAction) => waiting.has(action),
    slow: (action: FileAction) => slow.has(action),
  };
}

/** Advanced: the settings for people who look under the hood, and the ways to back up or reset. */
export function AdvancedTab({ onViewLogs }: { onViewLogs: () => void }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState<"settings" | "app" | undefined>(undefined);
  const dialogs = useFileDialogs();
  const waitingFor = (action: FileAction) => ({
    shown: dialogs.waiting(action),
    slow: dialogs.slow(action),
    text: t("settings.advanced.waitingForDialog"),
  });

  const exportDiagnostics = () =>
    commands
      .exportDiagnostics()
      .then((path) => {
        if (path) toast.success(t("settings.advanced.diagnostics.done", { path }));
      })
      .catch(report);

  const exportSettings = () =>
    commands
      .exportSettings()
      .then((path) => {
        if (path) toast.success(t("settings.advanced.export.done", { path }));
      })
      .catch(report);

  const importSettings = () => {
    const importing = beginChange(queryClient);
    return commands
      .importSettings()
      .then((imported) => {
        endChange(queryClient, importing, imported ?? undefined);
        if (imported) toast.success(t("settings.advanced.import.done"));
      })
      .catch((error: unknown) => {
        endChange(queryClient, importing, undefined);
        report(error);
      });
  };

  const resetSettings = () => {
    const resetting = beginChange(queryClient);
    commands
      .resetSettings()
      .then((saved) => {
        endChange(queryClient, resetting, saved);
        toast.success(t("settings.advanced.reset.done"));
      })
      .catch((error: unknown) => {
        endChange(queryClient, resetting, undefined);
        report(error);
      });
  };

  return (
    <div>
      <SettingsList tab="advanced" />
      <h2 className="mt-8 mb-2 text-xs font-medium text-muted-foreground">
        {t("settings.advanced.diagnostics.title")}
      </h2>
      <div className="rounded-lg border border-border">
        <ActionRow
          id="view-logs"
          label={t("settings.advanced.logs.view.label")}
          description={t("settings.advanced.logs.view.description")}
          button={t("settings.advanced.logs.view.button")}
          onClick={onViewLogs}
        />
        <ActionRow
          id="open-logs-folder"
          label={t("settings.advanced.logs.folder.label")}
          description={t("settings.advanced.logs.folder.description")}
          button={t("settings.advanced.logs.folder.button")}
          onClick={openLogsFolder}
        />
        <ActionRow
          id="export-diagnostics"
          label={t("settings.advanced.diagnostics.label")}
          description={t("settings.advanced.diagnostics.description")}
          button={t("settings.advanced.diagnostics.button")}
          waiting={waitingFor("export-diagnostics")}
          onClick={() => {
            dialogs.run("export-diagnostics", exportDiagnostics);
          }}
        />
      </div>
      <h2 className="mt-8 mb-2 text-xs font-medium text-muted-foreground">
        {t("settings.advanced.files")}
      </h2>
      <div className="rounded-lg border border-border">
        <ActionRow
          id="open-settings-file"
          label={t("settings.advanced.openFile.label")}
          description={t("settings.advanced.openFile.description")}
          button={t("settings.advanced.openFile.button")}
          onClick={openSettingsFile}
        />
        <ActionRow
          id="export-settings"
          label={t("settings.advanced.export.label")}
          description={t("settings.advanced.export.description")}
          button={t("settings.advanced.export.button")}
          waiting={waitingFor("export-settings")}
          onClick={() => {
            dialogs.run("export-settings", exportSettings);
          }}
        />
        <ActionRow
          id="import-settings"
          label={t("settings.advanced.import.label")}
          description={t("settings.advanced.import.description")}
          button={t("settings.advanced.import.button")}
          waiting={waitingFor("import-settings")}
          onClick={() => {
            dialogs.run("import-settings", importSettings);
          }}
        />
      </div>
      <h2 className="mt-8 mb-2 text-xs font-medium text-muted-foreground">
        {t("settings.advanced.reset.title")}
      </h2>
      <div className="rounded-lg border border-border">
        <ActionRow
          id="reset-settings"
          label={t("settings.advanced.reset.label")}
          description={t("settings.advanced.reset.description")}
          button={t("settings.advanced.reset.button")}
          onClick={() => {
            setConfirming("settings");
          }}
        />
        <ActionRow
          id="reset-app"
          label={t("settings.advanced.resetApp.label")}
          description={t("settings.advanced.resetApp.description")}
          button={t("settings.advanced.resetApp.button")}
          onClick={() => {
            setConfirming("app");
          }}
        />
      </div>

      <ConfirmDialog
        open={confirming === "settings"}
        onOpenChange={(open) => {
          if (!open) setConfirming(undefined);
        }}
        title={t("settings.advanced.reset.confirmTitle")}
        description={t("settings.advanced.reset.confirmDescription")}
        confirmLabel={t("settings.advanced.reset.confirm")}
        destructive
        onConfirm={resetSettings}
      />
      <ConfirmDialog
        open={confirming === "app"}
        onOpenChange={(open) => {
          if (!open) setConfirming(undefined);
        }}
        title={t("settings.advanced.resetApp.confirmTitle")}
        description={t("settings.advanced.resetApp.confirmDescription")}
        confirmLabel={t("settings.advanced.resetApp.confirm")}
        destructive
        onConfirm={resetArdenCode}
      />
    </div>
  );
}
