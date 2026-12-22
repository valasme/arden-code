import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { ArrowLeftIcon, DownloadIcon, RefreshCwIcon, ShieldAlertIcon } from "lucide-react";
import {
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { useFormatters } from "@/features/settings/useFormatters";
import { useInterfaceScale } from "@/features/settings/useInterfaceScale";
import { useTrustGate } from "@/features/sessions/useTrustGate";
import {
  type AvailablePlugin,
  commands,
  type PluginScope,
  type Project,
  type ShownCommand,
} from "@/ipc/bindings";
import { marketplacesQuery, pluginCatalogQuery } from "@/ipc/queries";
import { toAppError } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { usePluginsPageStore } from "@/state/pluginsPage";

import { afterChange } from "./afterChange";
import { ChangeOutcome } from "./ChangeOutcome";
import { CommandDialog } from "./CommandDialog";
import { InstallDialog } from "./InstallDialog";
import { useInstallProjects } from "./useInstallProjects";
import { PluginsProblem } from "./PluginsProblem";

/** Anthropic's official marketplace, by its name and where it comes from (ADR 0053). */
const OFFICIAL_MARKETPLACE = "claude-plugins-official";
const OFFICIAL_SOURCE = "anthropics/claude-plugins-official";

/**
 * The height of a row of the list at the normal size, in pixels (3.25rem), which every row has, so
 * the list can be drawn in part. The zoom and the text size make it taller with the text (#343).
 */
const ROW_HEIGHT = 52;

/**
 * The plugins that match what was typed in the sidebar's search, by name and description: the most
 * installed first, then by name (ADR 0053). Most plugins have no install count; they follow.
 */
export function discoverable(
  catalog: readonly AvailablePlugin[],
  query: string,
): AvailablePlugin[] {
  const wanted = query.trim().toLowerCase();
  return catalog
    .filter(
      (plugin) =>
        wanted === "" ||
        plugin.name.toLowerCase().includes(wanted) ||
        (plugin.description ?? "").toLowerCase().includes(wanted),
    )
    .toSorted((a, b) => (b.installs ?? -1) - (a.installs ?? -1) || a.name.localeCompare(b.name));
}

/**
 * A plugin's details: what it is, where it comes from, and what installing one can mean, with
 * Install, which asks who gets it first. While it installs, and once it has, the pane says so; the
 * plugins installed and offered are read again afterwards.
 */
function Details({
  plugin,
  onBack,
  headingRef,
}: {
  plugin: AvailablePlugin;
  onBack: () => void;
  /** The heading, which takes the focus when the details take the list's place. */
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const { t } = useTranslation();
  const formatters = useFormatters();
  const queryClient = useQueryClient();
  const [choosing, setChoosing] = useState(false);
  const { gate, dialog } = useTrustGate();
  const [toAccept, setToAccept] = useState<{
    shown: ShownCommand;
    asked: { scope: PluginScope; project: Project | undefined };
  } | null>(null);
  const projects = useInstallProjects();
  const install = useMutation({
    mutationFn: ({
      scope,
      project,
      accept,
    }: {
      scope: PluginScope;
      project: Project | undefined;
      accept: string | null;
    }) => commands.installPlugin({ id: plugin.id, scope, projectId: project?.id ?? null }, accept),
    onSuccess: (change, asked) => {
      // A command the marketplace declares is read before anything runs.
      if (change.shownCommand) setToAccept({ shown: change.shownCommand, asked });
    },
    onSettled: () => afterChange(queryClient),
  });
  const installs =
    plugin.installs === null
      ? t("plugins.discover.noInstalls")
      : t("plugins.discover.installs", {
          count: plugin.installs,
          formatted: formatters.number(plugin.installs),
        });

  return (
    <section aria-label={plugin.name} className="flex min-w-0 flex-col gap-4 overflow-y-auto p-5">
      <Button
        variant="ghost"
        size="sm"
        className="self-start @min-[40rem]/discover:hidden"
        onClick={onBack}
      >
        <ArrowLeftIcon aria-hidden strokeWidth={1.5} />
        {t("plugins.discover.back")}
      </Button>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h2
            ref={headingRef}
            tabIndex={-1}
            className="text-lg font-semibold break-words outline-none"
          >
            {plugin.name}
          </h2>
          <p className="text-xs text-muted-foreground">
            {plugin.marketplace} · {installs}
          </p>
        </div>
        <Button
          disabled={install.isPending}
          onClick={() => {
            setChoosing(true);
          }}
        >
          <DownloadIcon aria-hidden strokeWidth={1.5} />
          {t("plugins.install.open")}
        </Button>
      </div>
      <ChangeOutcome
        underWay={t("plugins.install.underWay", { name: plugin.name })}
        change={install}
      />
      {plugin.description ? <p className="text-sm">{plugin.description}</p> : null}
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs">
        <dt className="text-muted-foreground">{t("plugins.discover.marketplace")}</dt>
        <dd>{plugin.marketplace}</dd>
        <dt className="text-muted-foreground">{t("plugins.discover.version")}</dt>
        <dd>{plugin.version ?? t("plugins.discover.noVersion")}</dd>
        <dt className="text-muted-foreground">{t("plugins.discover.installsLabel")}</dt>
        <dd>{installs}</dd>
        <dt className="text-muted-foreground">{t("plugins.discover.source")}</dt>
        <dd className="font-mono break-all">{plugin.source}</dd>
      </dl>
      <p className="flex gap-2 text-xs text-muted-foreground">
        <ShieldAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" strokeWidth={1.5} />
        {t("plugins.discover.warning")}
      </p>
      <InstallDialog
        plugin={plugin}
        projects={projects}
        open={choosing}
        onOpenChange={setChoosing}
        onInstall={(scope, project) => {
          // A plugin for a project is installed only once the person trusts the project.
          void gate("claude", project, () => {
            install.mutate({ scope, project, accept: null });
            return true;
          });
        }}
      />
      {dialog}
      <CommandDialog
        shown={toAccept?.shown ?? null}
        marketplace={plugin.marketplace}
        onAnswer={(accepted) => {
          if (accepted && toAccept) {
            install.mutate({ ...toAccept.asked, accept: toAccept.shown.sha256 });
          }
          setToAccept(null);
        }}
      />
    </section>
  );
}

/**
 * The plugins as a list the keyboard moves through: the list holds the focus and names the chosen
 * row, and only the rows on screen are drawn, with the chosen one always among them, so the name
 * points at a row that is there (#304). The arrow keys move the choice; Enter or a click opens it.
 */
function PluginList({
  plugins,
  chosen,
  onChoose,
  onOpen,
  scroller,
}: {
  plugins: readonly AvailablePlugin[];
  chosen: string | null;
  /** Moves the choice to a row. */
  onChoose: (id: string) => void;
  /** Opens a row's details. */
  onOpen: (id: string) => void;
  scroller: RefObject<HTMLDivElement | null>;
}) {
  const { t } = useTranslation();
  const listId = useId();
  const at = plugins.findIndex((plugin) => plugin.id === chosen);
  const rowHeight = ROW_HEIGHT * useInterfaceScale();
  // The virtualizer's functions cannot be memoized, so the compiler leaves this component alone.
  // oxlint-disable-next-line react/incompatible-library
  const virtualizer = useVirtualizer({
    count: plugins.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => rowHeight,
    overscan: 8,
    getItemKey: (index) => plugins[index]?.id ?? index,
    rangeExtractor: (range) => {
      const drawn = defaultRangeExtractor(range);
      return at < 0 || drawn.includes(at) ? drawn : [...drawn, at].toSorted((a, b) => a - b);
    },
  });

  // The rows were placed at the old height: they are placed again at the new one.
  useEffect(() => {
    virtualizer.measure();
  }, [virtualizer, rowHeight]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = plugins.length - 1;
    const targets: Record<string, number> = {
      ArrowDown: Math.min(at + 1, last),
      ArrowUp: Math.max(at - 1, 0),
      Home: 0,
      End: last,
    };
    if (event.key === "Enter" && at >= 0) {
      event.preventDefault();
      const open = plugins[at];
      if (open) onOpen(open.id);
      return;
    }
    const next = targets[event.key];
    const plugin = next === undefined ? undefined : plugins[next];
    if (next === undefined || !plugin) return;
    event.preventDefault();
    onChoose(plugin.id);
    virtualizer.scrollToIndex(next);
  };

  return (
    <div
      ref={scroller}
      id={listId}
      // A list the keyboard moves through, with thousands of rows, which a native select cannot be.
      role="listbox"
      tabIndex={0}
      aria-label={t("plugins.discover.label")}
      aria-activedescendant={at >= 0 ? `${listId}-${String(at)}` : undefined}
      className="min-h-0 overflow-y-auto outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      onKeyDown={onKeyDown}
    >
      <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((row) => {
          const plugin = plugins[row.index];
          if (!plugin) return null;
          return (
            // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- the list takes the keys for the row it names: Enter opens it
            <div
              key={row.key}
              id={`${listId}-${String(row.index)}`}
              role="option"
              aria-selected={plugin.id === chosen}
              aria-posinset={row.index + 1}
              aria-setsize={plugins.length}
              // The list holds the focus and names the chosen row.
              tabIndex={-1}
              className={cn(
                "absolute inset-x-0 flex cursor-pointer flex-col justify-center gap-0.5 px-3 hover:bg-muted",
                plugin.id === chosen && "bg-accent text-accent-foreground hover:bg-accent",
              )}
              style={{ top: row.start, height: rowHeight }}
              onMouseDown={(event) => {
                // The list keeps the focus, so the arrow keys go on from the row clicked. The press
                // chooses nothing: the click, once the button comes up on the row, does.
                event.preventDefault();
                scroller.current?.focus();
              }}
              onClick={() => {
                onOpen(plugin.id);
              }}
            >
              <span data-plugin-name className="truncate text-sm font-medium">
                {plugin.name}
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {plugin.description ?? plugin.marketplace}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The Discover tab (ADR 0053, the prototype's variant A): every plugin the person's marketplaces
 * offer, read once in a run of Arden Code and again on Refresh, beside the chosen one's details.
 * Below the width of both panes, the details take the list's place, with a way back.
 */
export function DiscoverTab() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const query = usePluginsPageStore((state) => state.query);
  const catalog = useQuery(pluginCatalogQuery);
  const refresh = useMutation({
    mutationFn: () => commands.pluginCatalog(true),
    onSuccess: (fresh) => {
      queryClient.setQueryData(pluginCatalogQuery.queryKey, fresh);
    },
  });
  const [chosen, setChosen] = useState<string | null>(null);
  const [showing, setShowing] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // Where the focus goes once the details have taken the list's place, or given it back.
  const focusNext = useRef<"heading" | "list" | null>(null);
  useEffect(() => {
    const to = focusNext.current;
    focusNext.current = null;
    // In a wide window the list stays, and keeps the focus for the arrow keys.
    if (to === "heading" && list.current?.checkVisibility() === false) heading.current?.focus();
    if (to === "list") list.current?.focus();
  });
  const shown = useMemo(() => discoverable(catalog.data ?? [], query), [catalog.data, query]);
  // The first plugin is chosen until the person chooses another.
  const plugin = shown.find((candidate) => candidate.id === chosen) ?? shown[0] ?? null;

  const addOfficial = useMutation({
    mutationFn: () => commands.addMarketplace(OFFICIAL_SOURCE),
    onSettled: () => afterChange(queryClient),
  });
  // A newcomer whose Claude Code never opened its terminal has no marketplace yet. Only the
  // marketplaces Claude Code lists say so: one added may offer nothing, and a list not read says
  // nothing either way.
  const added = useQuery(marketplacesQuery).data;
  const officialMissing =
    added !== undefined && !added.some((marketplace) => marketplace.name === OFFICIAL_MARKETPLACE);
  const problem = refresh.error ?? addOfficial.error ?? catalog.error;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {/* Refresh's turning icon is told in words too, as every spinner's work is (ADR 0054). */}
          {catalog.data && !refresh.isPending
            ? t("plugins.discover.count", { count: shown.length })
            : catalog.isError
              ? ""
              : t("plugins.discover.reading")}
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={refresh.isPending || catalog.isFetching}
          onClick={() => {
            refresh.mutate();
          }}
        >
          <RefreshCwIcon
            aria-hidden
            strokeWidth={1.5}
            className={cn(refresh.isPending && "animate-spin")}
          />
          {t("plugins.discover.refresh")}
        </Button>
      </div>
      {officialMissing ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2.5 text-sm">
          <p>{t("plugins.discover.officialMissing")}</p>
          <Button
            variant="outline"
            size="sm"
            className="narrow:h-auto narrow:min-h-7 narrow:shrink narrow:py-1 narrow:whitespace-normal"
            disabled={addOfficial.isPending}
            onClick={() => {
              addOfficial.mutate();
            }}
          >
            {t("plugins.discover.addOfficial")}
          </Button>
        </div>
      ) : null}
      {problem ? <PluginsProblem error={toAppError(problem)} /> : null}
      {catalog.data ? (
        <div className="@container/discover">
          <div className="grid h-[max(20rem,calc(100vh-17rem))] grid-cols-1 overflow-hidden rounded-lg border border-border @min-[40rem]/discover:grid-cols-[minmax(0,18rem)_1fr]">
            <div
              className={cn(
                "flex min-h-0 flex-col @min-[40rem]/discover:border-e @min-[40rem]/discover:border-border",
                showing && plugin && "hidden @min-[40rem]/discover:flex",
              )}
            >
              <PluginList
                plugins={shown}
                chosen={plugin?.id ?? null}
                scroller={list}
                onChoose={setChosen}
                onOpen={(id) => {
                  setChosen(id);
                  setShowing(true);
                  focusNext.current = "heading";
                }}
              />
            </div>
            <div
              className={cn(
                "min-h-0 min-w-0",
                !(showing && plugin) && "hidden @min-[40rem]/discover:flex",
              )}
            >
              {plugin ? (
                <Details
                  // A plugin's install, under way or done, is its own.
                  key={plugin.id}
                  plugin={plugin}
                  headingRef={heading}
                  onBack={() => {
                    setShowing(false);
                    focusNext.current = "list";
                  }}
                />
              ) : (
                <p className="m-auto p-5 text-sm text-muted-foreground">
                  {shown.length === 0
                    ? t("plugins.discover.noMatch")
                    : t("plugins.discover.choose")}
                </p>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
