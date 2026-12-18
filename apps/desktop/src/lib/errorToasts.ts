import { t } from "i18next";
import { toast } from "sonner";

import type { AppError } from "@/ipc/bindings";

import { copyErrorDetails } from "./copyDetails";
import { errorWords } from "./errorWords";
import { reportError } from "./globalErrors";

/**
 * The text for a code, or the generic text when this version of the UI has none for it. An error that
 * names a file or folder also says what to do, which is where to find it (F-192).
 */
function what(error: AppError): string {
  const happened = errorWords(error.code, "what");
  const paths = error.paths ?? [];
  if (paths.length === 0) return happened;
  return `${happened} ${errorWords(error.code, "action", paths)}`;
}

function copyAction(error: AppError, description: string) {
  return {
    label: t("errorScreen.copyDetails"),
    onClick: () => {
      copyErrorDetails(error, { what: description }).catch(() => {
        toast(t("errorScreen.copyFailedShort"));
      });
    },
  };
}

/** Tells the user about an error nobody handled, with its code and a way to copy the details. */
export function showErrorToast(error: AppError) {
  const description = what(error);
  toast.error(t("notices.uiError", { code: error.code }), {
    description,
    duration: 12_000,
    action: copyAction(error, description),
  });
}

/**
 * Tells the user about something the app dealt with by itself, such as a settings file that had to
 * be replaced by the defaults. Quieter than an error, and it still carries the code.
 */
export function showNoticeToast(error: AppError) {
  const description = what(error);
  toast.warning(t("notices.title", { code: error.code }), {
    description,
    duration: 12_000,
    action: copyAction(error, description),
  });
}

/**
 * For something the person asked for that failed, and that nothing else will mention: logs it and tells
 * them, with its code, as for an error nobody handled.
 */
export function reportFailure(action: string, thrown: unknown) {
  reportError(action, thrown, showErrorToast);
}
