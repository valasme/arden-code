import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useFormatters } from "@/features/settings/useFormatters";
import { type BackgroundTask, commands, type FinishedTask, type TaskKind } from "@/ipc/bindings";
import { backgroundWorkQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";

/** How often how long each piece has run is written again, while the popover is open. */
const TICK_MS = 1000;

/** The time now, again every second while the component is shown. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, TICK_MS);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return now;
}

/** A piece of work's kind, and what it is: its description, or its kind when it has none. */
function useNames(task: { kind: TaskKind; description: string }) {
  const { t } = useTranslation();
  const kind = t(`sessions.backgroundWork.kinds.${task.kind}`);
  return { kind, description: task.description === "" ? kind : task.description };
}

/** A piece of work that runs: what it is, how long it has run, and its own Stop. */
function RunningRow({
  sessionId,
  task,
  now,
}: {
  sessionId: string;
  task: BackgroundTask;
  now: number;
}) {
  const { t } = useTranslation();
  const formatters = useFormatters();
  const { kind, description } = useNames(task);
  const [stopping, setStopping] = useState(false);

  const stop = () => {
    setStopping(true);
    commands.stopBackgroundTask(sessionId, task.id).catch((error: unknown) => {
      setStopping(false);
      showErrorToast(toAppError(error));
    });
  };

  return (
    <li className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs">{description}</p>
        <p className="text-xs text-muted-foreground tabular-nums">
          {t("sessions.backgroundWork.detail", {
            kind,
            detail: formatters.runTime(now - Date.parse(task.startedAt)),
          })}
        </p>
      </div>
      <Button
        variant="outline"
        size="xs"
        className="shrink-0"
        aria-label={t("sessions.backgroundWork.stop", { description })}
        disabled={stopping}
        onClick={stop}
      >
        {stopping ? t("sessions.backgroundWork.stopping") : t("sessions.backgroundWork.stopShort")}
      </Button>
    </li>
  );
}

/** A piece of work that ended: what it was, how it ended, and the agent's summary of it. */
function FinishedRow({ task }: { task: FinishedTask }) {
  const { t } = useTranslation();
  const { kind, description } = useNames(task);
  return (
    <li>
      <p className="truncate text-xs">{description}</p>
      <p className="text-xs text-muted-foreground">
        {t("sessions.backgroundWork.detail", {
          kind,
          detail: t(`sessions.backgroundWork.ended.${task.ended}`),
        })}
      </p>
      {task.summary === "" ? null : <p className="mt-0.5 text-xs">{task.summary}</p>}
    </li>
  );
}

/** The popover's lists. Drawn only while it is open, so the times tick only then. */
function Details({
  sessionId,
  running,
  finished,
  titleId,
}: {
  sessionId: string;
  running: BackgroundTask[];
  finished: FinishedTask[];
  titleId: string;
}) {
  const { t } = useTranslation();
  const finishedId = useId();
  const now = useNow();
  return (
    <>
      <h2 id={titleId} className="text-xs font-medium">
        {t("sessions.backgroundWork.title")}
      </h2>
      {running.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("sessions.backgroundWork.nothingRuns")}</p>
      ) : (
        <ul aria-labelledby={titleId} className="flex flex-col gap-2">
          {running.map((task) => (
            <RunningRow key={task.id} sessionId={sessionId} task={task} now={now} />
          ))}
        </ul>
      )}
      {finished.length === 0 ? null : (
        <section className="flex flex-col gap-2">
          <h3 id={finishedId} className="text-xs font-medium">
            {t("sessions.backgroundWork.finishedHeading")}
          </h3>
          <ul aria-labelledby={finishedId} className="flex max-h-64 flex-col gap-2 overflow-y-auto">
            {finished.map((task) => (
              <FinishedRow key={task.id} task={task} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/**
 * A Claude session's background work (ADR 0077): a quiet button on the line under the message box,
 * beside the figures, that says how much runs, and opens what runs, each with its kind, how long it
 * has run and its own Stop, and what finished, with how it ended. Nothing while there is nothing to
 * list. `/tasks` and `/workflows` open it too, so whether it is open is held outside.
 */
export function BackgroundWork({
  sessionId,
  open,
  onOpenChange,
}: {
  sessionId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const titleId = useId();
  const { data: work } = useQuery(backgroundWorkQuery(sessionId));
  const running = work?.running ?? [];
  const finished = work?.finished ?? [];
  const empty = running.length === 0 && finished.length === 0;

  // With nothing left to list it closes, so that it does not open by itself when work comes.
  useEffect(() => {
    if (empty && open) onOpenChange(false);
  }, [empty, open, onOpenChange]);
  if (empty) return null;

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          className="min-w-0 font-normal text-muted-foreground tabular-nums"
        >
          {running.length > 0
            ? t("sessions.backgroundWork.button", { count: running.length })
            : t("sessions.backgroundWork.buttonFinished", { count: finished.length })}
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-labelledby={titleId} className="flex w-80 flex-col gap-3">
        <Details sessionId={sessionId} running={running} finished={finished} titleId={titleId} />
      </PopoverContent>
    </Popover>
  );
}
