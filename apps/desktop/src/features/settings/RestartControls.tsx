import { useQueryClient } from "@tanstack/react-query";
import { RotateCwIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { commands } from "@/ipc/bindings";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";

import { whenSaved } from "./changes";
import { ToggleControl } from "./controls";

/**
 * Starts the app again, once every setting changed so far is saved, so that the next start has
 * them. A change that could not be saved has already been told, and nothing restarts for it.
 */
function useRestartApp() {
  const queryClient = useQueryClient();
  return () => {
    void whenSaved(queryClient).then((saved) => {
      if (!saved) return;
      commands.restartApp().catch((error: unknown) => {
        showErrorToast(toAppError(error));
      });
    });
  };
}

/**
 * Says a setting's change waits for a restart, and offers to do it now: a quiet strip across the
 * foot of the setting's row, the words under its name and Restart now under its control (#130).
 * Nothing while the setting is as Arden Code started with it.
 */
export function RestartNote({ changed }: { changed: boolean }) {
  const { t } = useTranslation();
  const restartApp = useRestartApp();
  if (!changed) return null;

  return (
    <div className="flex basis-full flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-md bg-muted py-1.5 ps-3 pe-1.5 forced-colors:border forced-colors:border-[CanvasText]">
      <p className="flex items-center gap-2 text-xs">
        <RotateCwIcon aria-hidden className="size-3.5 text-muted-foreground" strokeWidth={1.5} />
        {t("settings.restart.note")}
      </p>
      <Button size="xs" variant="outline" className="bg-background" onClick={restartApp}>
        {t("settings.restart.now")}
      </Button>
    </div>
  );
}

/** Asks whether to restart now for a change that needs it. Restarting waits while it is `saving`. */
function RestartPrompt({
  open,
  onOpenChange,
  description,
  saving,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  description: string;
  saving: boolean;
}) {
  const { t } = useTranslation();
  const restartApp = useRestartApp();

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("settings.restart.title")}
      description={description}
      confirmLabel={t("settings.restart.now")}
      cancelLabel={t("settings.restart.later")}
      confirmDisabled={saving}
      onConfirm={restartApp}
    />
  );
}

/**
 * A switch for a setting that only takes effect when Arden Code starts again: changing it away from
 * what the app started with asks whether to restart now, which waits until the change is saved. The
 * setting's `RestartNote` says so until it does.
 */
export function RestartToggle({
  id,
  checked,
  startedWith,
  prompt,
  onChange,
}: {
  id: string;
  checked: boolean;
  /** The value Arden Code started with, which is the one in effect. */
  startedWith: boolean;
  /** Says what changes the next time Arden Code starts. */
  prompt: string;
  /** Saves the change, and settles once it is saved or has failed. */
  onChange: (checked: boolean) => Promise<unknown>;
}) {
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);

  // At the end of the row like every other control (ADR 0032).
  return (
    <>
      <ToggleControl
        id={id}
        checked={checked}
        onChange={(value) => {
          setAsking(value !== startedWith);
          setSaving(true);
          onChange(value).then(
            () => {
              setSaving(false);
            },
            () => {
              // The failure is told on its own; there is nothing to restart for.
              setSaving(false);
              setAsking(false);
            },
          );
        }}
      />
      <RestartPrompt open={asking} onOpenChange={setAsking} description={prompt} saving={saving} />
    </>
  );
}
