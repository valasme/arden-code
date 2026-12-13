import { useQueryClient } from "@tanstack/react-query";
import { isTauri } from "@tauri-apps/api/core";
import { useEffect } from "react";

import { commands, events } from "@/ipc/bindings";
import { usageLimitsQuery } from "@/ipc/queries";
import { logger } from "@/lib/logger";
import { useTauriListener } from "@/lib/useTauriListener";

/**
 * Keeps the usage limits current (ADR 0043): Rust announces each change Claude Code reports, and
 * the window coming back into focus asks Claude Code again, which Rust does only when the figures
 * are more than 5 minutes old, as the person may have used Claude Code elsewhere. Draws nothing.
 */
export function UsageLimitsSync() {
  const queryClient = useQueryClient();

  useTauriListener(async () => {
    const stop = await events.usageLimitsChanged.listen(({ payload }) => {
      queryClient.setQueryData(usageLimitsQuery.queryKey, payload.limits);
    });
    // A change told before it listened is in the limits as they are now.
    void queryClient.fetchQuery({ ...usageLimitsQuery, staleTime: 0 }).catch((error: unknown) => {
      logger.warn("usage", `The usage limits could not be read: ${String(error)}`);
    });
    return stop;
  });

  useEffect(() => {
    if (!isTauri()) return undefined;
    // A failure is logged, not shown: the window gets the focus back often.
    const askAgain = () => {
      commands.refreshUsageLimits(true).catch((error: unknown) => {
        logger.warn("usage", `The usage limits could not be asked for again: ${String(error)}`);
      });
    };
    globalThis.addEventListener("focus", askAgain);
    return () => {
      globalThis.removeEventListener("focus", askAgain);
    };
  }, []);

  return null;
}
