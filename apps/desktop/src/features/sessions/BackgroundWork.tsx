import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ScrollRegion } from "@/components/ScrollRegion";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useFormatters } from "@/features/settings/useFormatters";
import { type BackgroundTask, commands, type FinishedTask, type TaskKind } from "@/ipc/bindings";
import { backgroundWorkQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";

/** How often how long each piece has run is written again, while the popover is open. */
const TICK_MS = 1000;

/**
 * How long a Stop the agent took waits for the work to end before Stop can be pressed again: the
 * agent may take it and the work still run (#328).
 */
export const STOP_WAIT_MS = 15_000;

/** A Stop being asked of the agent, or one it took, while the work has not ended yet. */
type Stopping = "asking" | "asked";

/**
 * The Stops of a session's background work, kept while the popover is closed. One the agent does
 * not take comes back at once and says why; one it takes comes back after {@link STOP_WAIT_MS}, if
 * the work still runs then (#328).
 */
function useStops(sessionId: string) {
  const [stops, setStops] = useState<ReadonlyMap<string, Stopping>>(() => new Map());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const mark = useCallback((taskId: string, stopping: Stopping | null) => {
    setStops((before) => {
      const after = new Map(before);
      if (stopping === null) after.delete(taskId);
      else after.set(taskId, stopping);
      return after;
    });
  }, []);

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, []);

  const stop = (taskId: string) => {
    if (stops.has(taskId)) return;
    mark(taskId, "asking");
    commands.stopBackgroundTask(sessionId, taskId).then(
      () => {
        mark(taskId, "asked");
        timers.current.set(
          taskId,
          setTimeout(() => {
            timers.current.delete(taskId);
            mark(taskId, null);
          }, STOP_WAIT_MS),
        );
      },
      (error: unknown) => {
        mark(taskId, null);
        showErrorToast(toAppError(error));
      },
    );
  };

  return { stopping: (taskId: string) => stops.has(taskId), stop };
}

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

/**
 * A piece of work that runs: what it is, how long it has run, and its own Stop. Stop keeps its
 * focus while it waits.
 */
function RunningRow({
  task,
  now,
  stopping,
  onStop,
}: {
  task: BackgroundTask;
  now: number;
  stopping: boolean;
  onStop: () => void;
}) {
  const { t } = useTranslation();
  const formatters = useFormatters();
  const { kind, description } = useNames(task);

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
        aria-disabled={stopping || undefined}
        onClick={() => {
          if (!stopping) onStop();
        }}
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
  running,
  finished,
  titleId,
  stops,
}: {
  running: BackgroundTask[];
  finished: FinishedTask[];
  titleId: string;
  stops: ReturnType<typeof useStops>;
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
            <RunningRow
              key={task.id}
              task={task}
              now={now}
              stopping={stops.stopping(task.id)}
              onStop={() => {
                stops.stop(task.id);
              }}
            />
          ))}
        </ul>
      )}
      {finished.length === 0 ? null : (
        <section className="flex flex-col gap-2">
          <h3 id={finishedId} className="text-xs font-medium">
            {t("sessions.backgroundWork.finishedHeading")}
          </h3>
          <ScrollRegion aria-labelledby={finishedId} className="max-h-64">
            <ul aria-labelledby={finishedId} className="flex flex-col gap-2">
              {finished.map((task) => (
                <FinishedRow key={task.id} task={task} />
              ))}
            </ul>
          </ScrollRegion>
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
  const stops = useStops(sessionId);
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
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="xs"
            className="min-w-0 font-normal text-muted-foreground tabular-nums"
          />
        }
      >
        {running.length > 0
          ? t("sessions.backgroundWork.button", { count: running.length })
          : t("sessions.backgroundWork.buttonFinished", { count: finished.length })}
      </PopoverTrigger>
      <PopoverContent aria-labelledby={titleId} className="flex w-80 flex-col gap-3">
        <Details running={running} finished={finished} titleId={titleId} stops={stops} />
      </PopoverContent>
    </Popover>
  );
}
