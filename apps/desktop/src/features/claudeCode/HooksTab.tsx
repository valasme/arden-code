import { useMutation, useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { useTranslation } from "react-i18next";

import { ErrorNote } from "@/components/ErrorNote";
import { Button } from "@/components/ui/button";
import { useUnavailableAgents } from "@/features/sessions/useUnavailableAgents";
import { commands, type BrokenSettingsFile, type Hook, type HooksStop } from "@/ipc/bindings";
import { claudeHooksQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";
import { matchesSearch } from "@/lib/search";
import { useClaudeCodePageStore } from "@/state/claudeCodePage";

import { useClaudeCodeProject } from "./useClaudeCodeProject";
import { useReadOnFocus } from "./useReadOnFocus";

/** How a hook reads: what kind it is, what it runs, the matcher, and where it comes from. */
function useHookWords() {
  const { t } = useTranslation();
  return (hook: Hook) => {
    const { handler, origin } = hook;
    const kind =
      handler.type === "other" ? handler.name : t(`claudeCode.hooks.types.${handler.type}`);
    const runs =
      handler.type === "command"
        ? handler.command
        : handler.type === "http"
          ? handler.url
          : handler.type === "mcpTool"
            ? t("claudeCode.hooks.mcpTool", { tool: handler.tool, server: handler.server })
            : handler.type === "other"
              ? null
              : handler.prompt;
    const from =
      origin.kind === "plugin"
        ? t("claudeCode.hooks.plugin", { name: origin.name })
        : t(`claudeCode.hooks.scopes.${origin.scope}`);
    const matches =
      hook.matcher === null ? null : t("claudeCode.hooks.matches", { matcher: hook.matcher });
    return { kind, runs, from, matches };
  };
}

/** Open file, for the settings file at `path`. */
function OpenFile({ path, onOpen }: { path: string; onOpen: (path: string) => void }) {
  const { t } = useTranslation();
  return (
    <Button
      variant="outline"
      size="sm"
      aria-label={t("claudeCode.hooks.openFileLabel", { path })}
      onClick={() => {
        onOpen(path);
      }}
    >
      {t("claudeCode.hooks.openFile")}
    </Button>
  );
}

/**
 * One hook: its kind and matcher, Not run when a setting stops it, what it runs, where it comes
 * from, and Open file for a file's.
 */
function HookRow({ hook, onOpen }: { hook: Hook; onOpen: (path: string) => void }) {
  const { t } = useTranslation();
  const words = useHookWords()(hook);
  const { origin } = hook;

  return (
    <li className="flex items-center gap-3 px-4 py-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span className="font-medium">{words.kind}</span>
          {words.matches === null ? null : (
            <span className="text-xs text-muted-foreground">{words.matches}</span>
          )}
          {hook.runs ? null : (
            <span className="rounded-sm border border-border px-1.5 text-xs text-muted-foreground">
              {t("claudeCode.hooks.notRun")}
            </span>
          )}
        </p>
        {words.runs === null ? null : <p className="font-mono text-xs break-all">{words.runs}</p>}
        <p className="text-xs break-all text-muted-foreground">
          {origin.kind === "settingsFile" ? `${words.from} · ${origin.path}` : words.from}
        </p>
      </div>
      {origin.kind === "settingsFile" ? <OpenFile path={origin.path} onOpen={onOpen} /> : null}
    </li>
  );
}

/** Each hook with a key from what it is; the same hook twice in a file is told apart by a count. */
function keyed(hooks: Hook[]): { key: string; hook: Hook }[] {
  const seen = new Map<string, number>();
  return hooks.map((hook) => {
    const what = JSON.stringify([hook.matcher, hook.handler, hook.origin]);
    const times = seen.get(what) ?? 0;
    seen.set(what, times + 1);
    return { key: `${what}#${times}`, hook };
  });
}

/** The hooks of one event, under its name. */
function EventHooks({
  event,
  hooks,
  onOpen,
}: {
  event: string;
  hooks: Hook[];
  onOpen: (path: string) => void;
}) {
  const { t } = useTranslation();
  const heading = useId();

  return (
    <section aria-labelledby={heading} className="flex flex-col gap-2">
      <h2 id={heading} className="font-mono text-sm font-medium">
        {event}
      </h2>
      <ul
        aria-label={t("claudeCode.hooks.eventLabel", { event })}
        className="divide-y divide-border rounded-lg border border-border"
      >
        {keyed(hooks).map(({ key, hook }) => (
          <HookRow key={key} hook={hook} onOpen={onOpen} />
        ))}
      </ul>
    </section>
  );
}

/** The settings that stop hooks, each saying which it stops, with its settings file and Open file. */
function StoppingSettings({
  stops,
  onOpen,
}: {
  stops: HooksStop[];
  onOpen: (path: string) => void;
}) {
  const { t } = useTranslation();

  return (
    <ul
      aria-label={t("claudeCode.hooks.stopsLabel")}
      className="divide-y divide-border rounded-lg border border-border"
    >
      {stops.map((stop) => (
        <li key={stop.setting} className="flex items-start gap-3 px-4 py-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
            <p>{t(`claudeCode.hooks.stops.${stop.stops}`, { setting: stop.setting })}</p>
            <p className="text-xs break-all text-muted-foreground">
              {`${t(`claudeCode.hooks.scopes.${stop.scope}`)} · ${stop.path}`}
            </p>
          </div>
          <OpenFile path={stop.path} onOpen={onOpen} />
        </li>
      ))}
    </ul>
  );
}

/** The settings files that do not parse, each with why and Open file. */
function BrokenFiles({
  files,
  onOpen,
}: {
  files: BrokenSettingsFile[];
  onOpen: (path: string) => void;
}) {
  const { t } = useTranslation();

  return (
    <ul
      aria-label={t("claudeCode.hooks.broken")}
      className="divide-y divide-border rounded-lg border border-destructive/40"
    >
      {files.map((file) => (
        <li key={file.path} className="flex items-start gap-3 px-4 py-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
            <p className="font-medium">{t(`claudeCode.hooks.scopes.${file.scope}`)}</p>
            <p className="font-mono text-xs break-all text-muted-foreground">{file.path}</p>
            <ErrorNote
              error={{
                code: "ARD-AGT-036",
                messageKey: "errors.ARD-AGT-036",
                details: file.why,
              }}
              ownWords={file.why}
            />
          </div>
          <OpenFile path={file.path} onOpen={onOpen} />
        </li>
      ))}
    </ul>
  );
}

/** The hooks in runs of one event each, in the order they come. */
function byEvent(hooks: Hook[]): { event: string; hooks: Hook[] }[] {
  const runs: { event: string; hooks: Hook[] }[] = [];
  for (const hook of hooks) {
    const last = runs.at(-1);
    if (last?.event === hook.event) last.hooks.push(hook);
    else runs.push({ event: hook.event, hooks: [hook] });
  }
  return runs;
}

/**
 * The Hooks tab (ADR 0079), read only, as Claude Code's own `/hooks` is: the hooks Claude Code runs
 * in the project, from the user, project, local and managed settings files and from the installed
 * plugins it loads, by event, each with its matcher, kind, what it runs and where it comes from. A
 * hook from a settings file has Open file; a settings file that does not parse is listed as broken,
 * with Open file. A setting that stops hooks, `disableAllHooks` or `allowManagedHooksOnly`, is
 * named with its file and Open file, and each hook it stops says Not run. It reads again when it
 * opens, on a project change and on window focus.
 */
export function HooksTab() {
  const { t } = useTranslation();
  const { projectId } = useClaudeCodeProject();
  const search = useClaudeCodePageStore((state) => state.query);
  const notInstalled = useUnavailableAgents().includes("claude");
  const hooks = useQuery(claudeHooksQuery(projectId));
  useReadOnFocus(hooks.refetch);
  const words = useHookWords();

  const openFile = useMutation({
    mutationFn: (path: string) => commands.openClaudeSettingsFile(projectId, path),
    onError: (error) => {
      showErrorToast(toAppError(error));
    },
  });
  const open = (path: string) => {
    openFile.mutate(path);
  };

  const data = hooks.data;
  const shown = (data?.hooks ?? []).filter((hook) => {
    const { kind, runs, from, matches } = words(hook);
    const path = hook.origin.kind === "settingsFile" ? hook.origin.path : "";
    const description = [matches, kind, runs, from, path].filter(Boolean).join(" ");
    return matchesSearch({ label: hook.event, description }, search);
  });

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">{t("claudeCode.hooks.readOnly")}</p>
      {data && !data.pluginsListed ? (
        <p className="text-sm text-muted-foreground">
          {notInstalled ? t("claudeCode.hooks.notInstalled") : t("claudeCode.hooks.notListed")}
        </p>
      ) : null}
      {hooks.isError ? <ErrorNote error={toAppError(hooks.error)} className="text-sm" /> : null}
      {data && data.stops.length > 0 ? <StoppingSettings stops={data.stops} onOpen={open} /> : null}
      {data && data.broken.length > 0 ? <BrokenFiles files={data.broken} onOpen={open} /> : null}
      {data === undefined ? (
        hooks.isPending ? (
          <p className="text-sm text-muted-foreground">{t("claudeCode.hooks.reading")}</p>
        ) : null
      ) : data.hooks.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("claudeCode.hooks.empty")}</p>
      ) : shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("claudeCode.hooks.noMatch")}</p>
      ) : (
        byEvent(shown).map((run) => (
          <EventHooks key={run.event} event={run.event} hooks={run.hooks} onOpen={open} />
        ))
      )}
    </div>
  );
}
