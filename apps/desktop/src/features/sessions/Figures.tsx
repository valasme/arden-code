import { Fragment, type ReactNode, useId } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { levelOf, type UsageLevel } from "@/features/agents/usageLimits";
import { useShownUsage } from "@/features/agents/useUsageLimits";
import { useFormatters } from "@/features/settings/useFormatters";
import { useSettings } from "@/features/settings/useSettings";
import type { ContextWindow, UsageWindow } from "@/ipc/bindings";
import { useMovingNumber } from "@/lib/useMovingNumber";
import { cn } from "@/lib/utils";

/** From this share of the point where the agent CLI compacts the conversation, it is near. */
const NEAR_COMPACTING = 0.8;

/**
 * How near a context window is to being compacted: from 80% of the point where the agent CLI
 * compacts it, or of the whole window when it does not (ADR 0044).
 */
function contextLevelOf(window: ContextWindow): UsageLevel {
  const limit = window.compactsAt ?? window.size;
  return window.used >= limit * NEAR_COMPACTING ? "near" : "normal";
}

/** One figure in the button, emphasized near its limit. */
function Figure({ level, children }: { level: UsageLevel; children: ReactNode }) {
  return (
    <span
      data-level={level}
      className={cn("whitespace-nowrap", level !== "normal" && "font-medium text-foreground")}
    >
      {children}
    </span>
  );
}

/** How full the session's context window is, in the button. */
function ContextFigure({ window }: { window: ContextWindow }) {
  const { t } = useTranslation();
  const percent = useMovingNumber(window.percent);
  return (
    <Figure level={contextLevelOf(window)}>{t("sessions.figures.context", { percent })}</Figure>
  );
}

/**
 * One usage limit in the button: its percentage, emphasized from 80% or Claude Code's warning, and,
 * at its limit, when it resets (ADR 0043).
 */
function UsageFigure({ window, now }: { window: UsageWindow; now: Date }) {
  const { t } = useTranslation();
  const formatters = useFormatters();
  const level = levelOf(window);
  const percent = useMovingNumber(window.percent);
  return (
    <Figure level={level}>
      {level !== "reached"
        ? t(`sessions.figures.${window.kind}`, { percent })
        : window.resetsAt === null
          ? t(`sessions.figures.${window.kind}Reached`)
          : t(`sessions.figures.${window.kind}ReachedResets`, {
              time: formatters.resetTime(new Date(window.resetsAt), now),
            })}
    </Figure>
  );
}

/** The context window's details: the tokens used, where it is compacted, and what fills it. */
function ContextDetails({ window, headingId }: { window: ContextWindow; headingId: string }) {
  const { t } = useTranslation();
  const formatters = useFormatters();
  const percent = useMovingNumber(window.percent);
  return (
    <section>
      <h2 id={headingId} className="text-xs font-medium">
        {t("sessions.figures.contextWindow")}
      </h2>
      <p className="mt-1 text-xs tabular-nums">
        {t("sessions.figures.contextUsed", {
          percent,
          used: formatters.tokens(window.used),
          size: formatters.tokens(window.size),
        })}
      </p>
      <p className="text-xs text-muted-foreground tabular-nums">
        {window.compactsAt === null
          ? t("sessions.figures.notCompacted")
          : t("sessions.figures.compactedAt", {
              percent: Math.round((window.compactsAt / window.size) * 100),
            })}
      </p>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
        {/* What is loaded only when needed is not in the window yet. */}
        {window.parts
          .filter((part) => part.kind !== "deferred")
          .map((part) => (
            <Fragment key={part.name}>
              <dt className="text-muted-foreground">{part.name}</dt>
              <dd className="text-end tabular-nums">{formatters.tokens(part.tokens)}</dd>
            </Fragment>
          ))}
      </dl>
    </section>
  );
}

/** The usage limits' details: each window's percentage and when it resets. */
function UsageDetails({
  windows,
  now,
  headingId,
}: {
  windows: UsageWindow[];
  now: Date;
  headingId: string;
}) {
  const { t } = useTranslation();
  return (
    <section>
      <h2 id={headingId} className="text-xs font-medium">
        {t("sessions.figures.usageLimits")}
      </h2>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
        {windows.map((window) => (
          <Fragment key={window.kind}>
            <dt className="text-muted-foreground">
              {t(`sessions.figures.windows.${window.kind}`)}
            </dt>
            <dd className="text-end tabular-nums">
              <UsageDetail window={window} now={now} />
            </dd>
          </Fragment>
        ))}
      </dl>
    </section>
  );
}

/** One usage limit's percentage and when it resets. */
function UsageDetail({ window, now }: { window: UsageWindow; now: Date }) {
  const { t } = useTranslation();
  const formatters = useFormatters();
  const percent = useMovingNumber(window.percent);
  if (window.resetsAt === null) return t("sessions.figures.used", { percent });
  const time = formatters.resetTime(new Date(window.resetsAt), now);
  return t("sessions.figures.usedAndReset", { percent, time });
}

/**
 * The figures under the message box (ADR 0044, ADR 0045): how full the session's context window is, when its agent has
 * reported it, and the usage limits Claude Code reports, whatever session is open, in one quiet
 * button that opens their details. Nothing when there is nothing to show. A percentage that changes
 * counts to its new value (ADR 0110).
 */
export function Figures({ contextWindow = null }: { contextWindow?: ContextWindow | null }) {
  const id = useId();
  const usage = useShownUsage();
  const { now } = usage;
  const windows = useSettings().agents.showUsageLimits ? usage.windows : [];
  if (contextWindow === null && windows.length === 0) return null;

  const figures = [
    ...(contextWindow === null ? [] : [<ContextFigure key="context" window={contextWindow} />]),
    ...windows.map((window) => <UsageFigure key={window.kind} window={window} now={now} />),
  ];
  const contextHeading = `${id}-context`;
  const usageHeading = `${id}-usage`;
  const headings = [
    ...(contextWindow === null ? [] : [contextHeading]),
    ...(windows.length === 0 ? [] : [usageHeading]),
  ];

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="xs"
            className="min-w-0 font-normal text-muted-foreground tabular-nums"
          />
        }
      >
        {figures.map((figure, index) => (
          <Fragment key={figure.key}>
            {index > 0 ? (
              <>
                {" "}
                <span aria-hidden>·</span>{" "}
              </>
            ) : null}
            {figure}
          </Fragment>
        ))}
      </PopoverTrigger>
      <PopoverContent aria-labelledby={headings.join(" ")} className="flex flex-col gap-4">
        {contextWindow === null ? null : (
          <ContextDetails window={contextWindow} headingId={contextHeading} />
        )}
        {windows.length === 0 ? null : (
          <UsageDetails windows={windows} now={now} headingId={usageHeading} />
        )}
      </PopoverContent>
    </Popover>
  );
}
