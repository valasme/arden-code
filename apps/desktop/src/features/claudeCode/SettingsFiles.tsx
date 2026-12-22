import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { ErrorNote } from "@/components/ErrorNote";
import { OpensInPlace } from "@/components/OpensInPlace";
import { Button } from "@/components/ui/button";
import { commands, type BrokenSettingsFile } from "@/ipc/bindings";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";

/**
 * Opens one of the project's settings files in the program the system uses for it (ADR 0079); a
 * failure says so in a notice.
 */
export function useOpenSettingsFile(projectId: string): (path: string) => void {
  const openFile = useMutation({
    mutationFn: (path: string) => commands.openClaudeSettingsFile(projectId, path),
    onError: (error) => {
      showErrorToast(toAppError(error));
    },
  });
  return (path: string) => {
    openFile.mutate(path);
  };
}

/** Open file, for the settings file at `path`. */
export function OpenFile({ path, onOpen }: { path: string; onOpen: (path: string) => void }) {
  const { t } = useTranslation();
  return (
    <Button
      variant="outline"
      size="sm"
      aria-label={t("claudeCode.settingsFiles.openFileLabel", { path })}
      onClick={() => {
        onOpen(path);
      }}
    >
      {t("claudeCode.settingsFiles.openFile")}
    </Button>
  );
}

/** The settings files that do not parse, each with its scope, why and Open file. */
export function BrokenSettingsFiles({
  files,
  onOpen,
}: {
  files: BrokenSettingsFile[];
  onOpen: (path: string) => void;
}) {
  const { t } = useTranslation();

  return (
    <OpensInPlace>
      <ul
        aria-label={t("claudeCode.settingsFiles.broken")}
        className="divide-y divide-border rounded-lg border border-destructive/40"
      >
        {files.map((file) => (
          <li key={file.path} className="flex items-start gap-3 px-4 py-3">
            <div className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
              <p className="font-medium">{t(`claudeCode.scopes.${file.scope}`)}</p>
              <p className="font-mono text-xs break-all text-muted-foreground">{file.path}</p>
              <ErrorNote
                error={{
                  code: "ARD-AGT-036",
                  messageKey: "errors.ARD-AGT-036",
                  details: file.why,
                }}
                ownWords={file.why}
              />
            </div>
            <OpenFile path={file.path} onOpen={onOpen} />
          </li>
        ))}
      </ul>
    </OpensInPlace>
  );
}
