import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { commands, type Marketplace, type MarketplaceAction } from "@/ipc/bindings";
import { installedPluginsQuery, marketplacesQuery } from "@/ipc/queries";
import { toAppError } from "@/lib/errors";
import { usePluginsPageStore } from "@/state/pluginsPage";

import { afterChange } from "./afterChange";
import { ChangeOutcome } from "./ChangeOutcome";
import { PluginsProblem } from "./PluginsProblem";

/** What tells a marketplace apart: the agent it is for, and its name. */
const marketplaceKey = (agent: string, name: string) => `${agent}:${name}`;

/**
 * One marketplace: its name, where it comes from, Update, and Remove after a confirmation that
 * says which installed plugins it uninstalls with it (ADR 0053): `installedFrom` counts each plugin
 * once, wherever it is installed, and is undefined when they could not be read.
 */
function MarketplaceRow({
  marketplace,
  installedFrom,
}: {
  marketplace: Marketplace;
  installedFrom: number | undefined;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const change = useMutation({
    mutationFn: (action: MarketplaceAction) => commands.changeMarketplace(action, marketplace.name),
    onSettled: () => afterChange(queryClient),
  });

  return (
    <li className="flex flex-col gap-1 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h2 className="text-sm font-medium">{marketplace.name}</h2>
        <span className="ms-auto flex gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={change.isPending}
            aria-label={t("plugins.marketplaces.updateLabel", { name: marketplace.name })}
            onClick={() => {
              change.mutate("update");
            }}
          >
            {t("plugins.marketplaces.update")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={change.isPending}
            aria-label={t("plugins.marketplaces.removeLabel", { name: marketplace.name })}
            onClick={() => {
              setConfirming(true);
            }}
          >
            {t("plugins.marketplaces.remove")}
          </Button>
        </span>
      </div>
      <p className="font-mono text-xs break-all text-muted-foreground">{marketplace.source}</p>
      <ChangeOutcome
        underWay={t("plugins.marketplaces.changing", { name: marketplace.name })}
        change={change}
      />
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("plugins.marketplaces.removeTitle", { name: marketplace.name })}
        description={
          installedFrom === undefined
            ? t("plugins.marketplaces.removeDescriptionUnknown")
            : t("plugins.marketplaces.removeDescription", { count: installedFrom })
        }
        confirmLabel={t("plugins.marketplaces.remove")}
        destructive
        onConfirm={() => {
          setConfirming(false);
          change.mutate("remove");
        }}
      />
    </li>
  );
}

/** Adds a marketplace from what the person types, and says what became of it. */
export function AddMarketplace() {
  const { t } = useTranslation();
  const id = useId();
  const queryClient = useQueryClient();
  const [source, setSource] = useState("");
  const add = useMutation({
    mutationFn: (typed: string) => commands.addMarketplace(typed),
    onSettled: () => afterChange(queryClient),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (source.trim() === "") return;
    add.mutate(source.trim());
  };

  return (
    <form className="flex flex-col gap-2" onSubmit={submit}>
      <label htmlFor={`${id}-source`} className="text-sm font-medium">
        {t("plugins.marketplaces.source")}
      </label>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {t("plugins.marketplaces.sourceHint")}
      </p>
      <div className="flex gap-2">
        <Input
          id={`${id}-source`}
          aria-describedby={`${id}-hint`}
          value={source}
          placeholder="owner/repo"
          onChange={(event) => {
            setSource(event.target.value);
          }}
        />
        <Button type="submit" disabled={add.isPending || source.trim() === ""}>
          {t("plugins.marketplaces.add")}
        </Button>
      </div>
      <ChangeOutcome underWay={t("plugins.marketplaces.adding")} change={add} />
    </form>
  );
}

/**
 * The Marketplaces tab (ADR 0053): the person's marketplaces, each with Update and Remove, and a
 * way to add one from a GitHub \`owner/repo\`, a git address, a folder or a \`marketplace.json\`
 * address. The sidebar's search filters them by name, and a status says what is shown (#304).
 */
export function MarketplacesTab() {
  const { t } = useTranslation();
  const query = usePluginsPageStore((state) => state.query);
  const known = useQuery(marketplacesQuery);
  const installed = useQuery(installedPluginsQuery).data;
  // The plugins installed from each marketplace, each once however many scopes it is installed at.
  const installedFrom = useMemo(() => {
    if (installed === undefined) return undefined;
    const ids = new Map<string, Set<string>>();
    for (const plugin of installed) {
      const key = marketplaceKey(plugin.agent, plugin.marketplace);
      ids.set(key, (ids.get(key) ?? new Set()).add(plugin.id));
    }
    return ids;
  }, [installed]);
  const wanted = query.trim().toLowerCase();
  const shown =
    known.data?.filter((marketplace) => marketplace.name.toLowerCase().includes(wanted)) ?? [];
  const status =
    known.data === undefined
      ? t("plugins.marketplaces.reading")
      : known.data.length === 0
        ? t("plugins.marketplaces.none")
        : shown.length === 0
          ? t("plugins.marketplaces.noMatch")
          : t("plugins.marketplaces.count", { count: shown.length });

  return (
    <div className="flex flex-col gap-6">
      <AddMarketplace />
      {known.isError ? <PluginsProblem error={toAppError(known.error)} /> : null}
      {/* Said on screen when there is no list, and only to a screen reader beside one. */}
      {known.isError ? null : (
        <p role="status" className={shown.length > 0 ? "sr-only" : "text-sm text-muted-foreground"}>
          {status}
        </p>
      )}
      {shown.length === 0 ? null : (
        <ul
          aria-label={t("plugins.marketplaces.label")}
          className="divide-y divide-border rounded-lg border border-border"
        >
          {shown.map((marketplace) => (
            <MarketplaceRow
              key={marketplaceKey(marketplace.agent, marketplace.name)}
              marketplace={marketplace}
              installedFrom={
                installedFrom?.get(marketplaceKey(marketplace.agent, marketplace.name))?.size ??
                (installedFrom ? 0 : undefined)
              }
            />
          ))}
        </ul>
      )}
    </div>
  );
}
