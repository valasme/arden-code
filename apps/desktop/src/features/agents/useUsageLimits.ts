import { useQuery } from "@tanstack/react-query";
import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

import { commands, type UsageLimits, type UsageWindow } from "@/ipc/bindings";
import { usageLimitsQuery } from "@/ipc/queries";
import { logger } from "@/lib/logger";
import { useMinuteClock } from "@/lib/minuteClock";

import { shownWindows } from "./usageLimits";

const unknown: UsageLimits = { report: "unknown", windows: [] };

/**
 * The person's usage limits, as Claude Code last reported them (ADR 0043). `UsageLimitsSync` keeps
 * them current.
 */
export function useUsageLimits(): UsageLimits {
  const { data } = useQuery(usageLimitsQuery);
  return data ?? unknown;
}

/** The longest a timer waits: longer ones fire at once in some browsers. */
const LONGEST_WAIT = 2_147_483_647;

/**
 * The latest reset Claude Code was asked again at: each reset is asked about once, however many
 * places show the limits.
 */
let askedAtReset = 0;

/**
 * The usage limits to show now, and the time they are shown for (ADR 0043): read again each minute,
 * for "resets in", and at the moment the next window resets, when it starts again at 0% and Claude
 * Code is asked again, without waiting for a minute or another render.
 */
export function useShownUsage(): { limits: UsageLimits; windows: UsageWindow[]; now: Date } {
  const limits = useUsageLimits();
  const clock = useMinuteClock();
  // When the last reset this page saw pass, between two of the clock's minutes.
  const [passed, setPassed] = useState(0);
  const now = new Date(Math.max(clock.getTime(), passed));
  const nextReset = Math.min(
    ...limits.windows
      .map((window) => (window.resetsAt === null ? Number.NaN : Date.parse(window.resetsAt)))
      .filter((at) => at > now.getTime()),
  );

  useEffect(() => {
    if (!Number.isFinite(nextReset)) return undefined;
    const timer = setTimeout(
      () => {
        setPassed(Date.now());
        if (!isTauri() || nextReset <= askedAtReset) return;
        askedAtReset = nextReset;
        commands.refreshUsageLimits(false).catch((error: unknown) => {
          logger.warn(
            "usage",
            `The usage limits could not be asked for at a reset: ${String(error)}`,
          );
        });
      },
      Math.min(Math.max(nextReset - Date.now(), 0) + 50, LONGEST_WAIT),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [nextReset]);

  return { limits, windows: shownWindows(limits, now), now };
}
