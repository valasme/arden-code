import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ErrorNote } from "@/components/ErrorNote";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFormatters } from "@/features/settings/useFormatters";
import { commands, type Entry } from "@/ipc/bindings";
import { logsQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";
import { cn } from "@/lib/utils";

import {
  filterEntries,
  indexEntries,
  levelNameOf,
  levels,
  noFilter,
  sourcesOf,
  type LogFilter,
} from "./filter";

/** How many entries the table shows at once: a page, older and newer ones a page away (F-368). */
const PAGE = 200;

const selectClass =
  "h-8 border border-input bg-background px-2 text-xs text-foreground dark:bg-input/30";

const levelClass: Record<string, string> = {
  error: "text-destructive font-medium",
  warn: "font-medium",
  debug: "text-muted-foreground",
  trace: "text-muted-foreground",
};

const noEntries: readonly Entry[] = [];

/**
 * The log files, newest entry first, with filters for level, source and text, a page of entries at
 * a time. While it reads, it says so; a read that fails says so with Try again, and one that fails
 * again keeps the entries read before (F-092).
 */
export function LogViewer() {
  const { t } = useTranslation();
  const formatters = useFormatters();
  const { data, error, isPending, isFetching, refetch } = useQuery(logsQuery);
  const [filter, setFilter] = useState<LogFilter>(noFilter);
  const [page, setPage] = useState(0);
  const status = useRef<HTMLParagraphElement>(null);

  const entries = data?.entries ?? noEntries;
  const index = useMemo(() => indexEntries(entries), [entries]);
  const matching = useMemo(() => filterEntries(index, filter), [index, filter]);
  const sources = useMemo(() => {
    const found = sourcesOf(entries);
    // A source chosen before the entries were read again stays, with nothing to show (F-268).
    return filter.source === "all" || found.includes(filter.source)
      ? found
      : [...found, filter.source].toSorted((a, b) => a.localeCompare(b));
  }, [entries, filter.source]);
  const pages = Math.max(1, Math.ceil(matching.length / PAGE));
  const at = Math.min(page, pages - 1);
  const visible = matching.slice(at * PAGE, (at + 1) * PAGE);

  const change = (next: Partial<LogFilter>) => {
    setFilter({ ...filter, ...next });
    setPage(0);
  };
  // The page moves, and the buttons with it: the focus goes to what the page says it shows, which
  // stays (F-297).
  const turnTo = (next: number) => {
    setPage(next);
    status.current?.focus();
  };

  const time = (timestamp: string) => {
    const date = new Date(timestamp);
    // A time that cannot be read is shown as it is written (F-040).
    return Number.isNaN(date.getTime()) ? timestamp : formatters.dateTime(date);
  };

  // What the page says it shows, with what was left out of the read when it says anything.
  const shows = () => {
    if (isPending) return isFetching ? t("logs.reading") : "";
    if (entries.length === 0) return data?.unreadable === 0 ? t("logs.none") : "";
    const said =
      matching.length === 0
        ? t("logs.empty")
        : t("logs.showing", {
            from: formatters.number(at * PAGE + 1),
            to: formatters.number(at * PAGE + visible.length),
            total: formatters.number(matching.length),
          });
    // The number read, which the bytes read can make fewer than the most it reads.
    const limit = data?.limited
      ? ` ${t("logs.limited", { count: entries.length, formatted: formatters.number(entries.length) })}`
      : "";
    return said + limit;
  };

  return (
    <main className="h-full overflow-y-auto">
      <div className="mx-auto max-w-[64rem] px-6 pt-8 pb-12">
        <PageHeader title={t("logs.title")} description={t("logs.description")} />

        <search className="mb-4 flex flex-wrap items-end gap-3" aria-label={t("logs.filters")}>
          <label className="flex flex-col gap-1 text-xs">
            {t("logs.level")}
            <select
              className={selectClass}
              value={filter.level}
              onChange={(event) => {
                const value = event.target.value;
                change({ level: levels.find((level) => level === value) ?? "all" });
              }}
            >
              <option value="all">{t("logs.levelAll")}</option>
              {levels.map((level) => (
                <option key={level} value={level}>
                  {t(`logs.levels.${level}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs">
            {t("logs.source")}
            <select
              className={selectClass}
              value={filter.source}
              onChange={(event) => {
                change({ source: event.target.value });
              }}
            >
              <option value="all">{t("logs.sourceAll")}</option>
              {sources.map((source) => (
                <option key={source} value={source}>
                  {source}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-48 flex-1 flex-col gap-1 text-xs">
            {t("logs.search")}
            <Input
              type="search"
              value={filter.text}
              onChange={(event) => {
                change({ text: event.target.value });
              }}
            />
          </label>
          <Button
            variant="outline"
            disabled={isFetching}
            onClick={() => {
              refetch().catch(() => {});
            }}
          >
            {t("logs.refresh")}
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              commands.openLogsFolder().catch((failure: unknown) => {
                showErrorToast(toAppError(failure));
              });
            }}
          >
            {t("logs.folder")}
          </Button>
        </search>

        {error && !isFetching ? (
          <div className="mb-4 flex flex-col items-start gap-2 text-sm">
            {data === undefined ? null : <p>{t("logs.stale")}</p>}
            <ErrorNote error={toAppError(error)} />
            {data === undefined ? (
              <Button
                variant="outline"
                onClick={() => {
                  refetch().catch(() => {});
                }}
              >
                {t("logs.readAgain")}
              </Button>
            ) : null}
          </div>
        ) : null}
        {data && data.unreadable > 0 ? (
          <p className="mb-4 text-sm">
            {t("logs.unreadable", {
              count: data.unreadable,
              formatted: formatters.number(data.unreadable),
            })}
          </p>
        ) : null}

        {/* What the page shows, said as it changes, and where the focus goes when the page moves
            (F-297). It stays in place for every state, so a screen reader hears each change. */}
        <p
          ref={status}
          role="status"
          tabIndex={-1}
          className="mb-3 text-xs text-muted-foreground focus-visible:outline-none"
        >
          {shows()}
        </p>

        {visible.length === 0 ? null : (
          <>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th scope="col" className="py-1 pr-3 font-medium">
                    {t("logs.time")}
                  </th>
                  <th scope="col" className="py-1 pr-3 font-medium">
                    {t("logs.level")}
                  </th>
                  <th scope="col" className="py-1 pr-3 font-medium">
                    {t("logs.source")}
                  </th>
                  <th scope="col" className="py-1 font-medium">
                    {t("logs.message")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.map((entry, place) => (
                  <tr
                    // Entries have no identity of their own: a row is its place on the page.
                    // oxlint-disable-next-line react/no-array-index-key
                    key={`${at}-${place}`}
                    className="border-t border-border align-top"
                  >
                    <td className="py-1 pr-3 whitespace-nowrap tabular-nums">
                      {time(entry.timestamp)}
                    </td>
                    <td className={cn("py-1 pr-3", levelClass[entry.level])}>
                      {levelNameOf(entry.level)
                        ? t(`logs.levels.${levelNameOf(entry.level) ?? "info"}`)
                        : entry.level}
                    </td>
                    <td className="py-1 pr-3 break-all">{entry.source}</td>
                    <td className="py-1 break-words">
                      {entry.message}
                      {entry.code ? (
                        <span className="text-muted-foreground"> ({entry.code})</span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-3 flex items-center gap-3">
              {at > 0 ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    turnTo(at - 1);
                  }}
                >
                  {t("logs.newer")}
                </Button>
              ) : null}
              {at < pages - 1 ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    turnTo(at + 1);
                  }}
                >
                  {t("logs.older")}
                </Button>
              ) : null}
            </div>
          </>
        )}
      </div>
    </main>
  );
}
