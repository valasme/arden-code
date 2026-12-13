import type { QueryClient } from "@tanstack/react-query";
import { t } from "i18next";
import { toast } from "sonner";

import { toAppError } from "@/lib/errors";
import { logger } from "@/lib/logger";

/**
 * Reads again what a change to plugins changed (ADR 0053): what is installed, what the
 * marketplaces offer, and the slash commands, so that a new plugin's skills can be run at once.
 * Never fails: the change's own outcome stands, and a failure to read again is said apart from it.
 */
export async function afterChange(queryClient: QueryClient): Promise<void> {
  const read = await Promise.allSettled([
    queryClient.invalidateQueries({ queryKey: ["plugins"], refetchType: "all" }),
    // Each project's slash commands that the page has asked for.
    queryClient.refetchQueries({ queryKey: ["claude-catalog"] }, { throwOnError: true }),
  ]);
  const failed = read.find((result) => result.status === "rejected");
  if (failed === undefined) return;
  const error = toAppError(failed.reason);
  logger.warn(
    "plugins",
    `Reading the plugins again after a change failed: ${error.details ?? error.messageKey}`,
    error.code,
  );
  toast.warning(t("plugins.notReadAgain"), { description: error.code });
}
