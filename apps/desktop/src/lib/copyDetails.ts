import { isTauri } from "@tauri-apps/api/core";

import { commands, type AppError } from "@/ipc/bindings";

import { writeClipboard } from "./clipboard";
import { errorReport } from "./errors";

interface CopyContext {
  /** What happened, in words. */
  what: string;
  version?: string | undefined;
}

/**
 * A description of an error, fit to share: Rust removes the user's folder, email addresses and
 * secrets from it first.
 */
export async function errorDetails(error: AppError, context: CopyContext): Promise<string> {
  const report = errorReport(error, {
    ...context,
    // The path only: an address can carry data that should not be shared.
    page: window.location.pathname,
    time: new Date(),
  });
  return isTauri() ? commands.redactText(report) : report;
}

/** Puts the description of an error on the clipboard, as {@link errorDetails} gives it. */
export async function copyErrorDetails(error: AppError, context: CopyContext): Promise<void> {
  await writeClipboard(await errorDetails(error, context));
}
