import { useId } from "react";
import { type TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import { PageHeader } from "@/components/PageHeader";
import { matchesSearch } from "@/lib/search";

import { settingDefinitions } from "./definitions";
import { SettingItem } from "./SettingItem";

/** The settings, from every tab, whose name or description contains what was typed. */
export function findSettings(query: string, t: TFunction) {
  return settingDefinitions.filter((definition) =>
    matchesSearch(
      { label: t(definition.labelKey), description: t(definition.descriptionKey) },
      query,
    ),
  );
}

/** What the search says to a screen reader: how many settings match, or that none does. */
export function searchStatus(query: string, t: TFunction): string {
  if (query.trim() === "") return "";
  const count = findSettings(query, t).length;
  return count === 0 ? t("settings.search.empty") : t("settings.search.found", { count });
}

/**
 * The settings that match what was typed, under a heading of their own: the page keeps one while
 * it searches, and the focus stays in the search (#327).
 */
export function SettingsSearchResults({ query }: { query: string }) {
  const { t } = useTranslation();
  const headingId = useId();
  const found = findSettings(query, t);

  return (
    <>
      <div id={headingId}>
        <PageHeader title={t("settings.search.resultsLabel")} />
      </div>
      {found.length === 0 ? (
        // The layout's status says it as well, for a screen reader.
        <p aria-hidden className="py-4 text-sm text-muted-foreground">
          {t("settings.search.empty")}
        </p>
      ) : (
        <ul aria-labelledby={headingId}>
          {found.map((definition) => (
            <li key={definition.id} className="border-b border-border last:border-b-0">
              <p className="pt-3 text-xs text-muted-foreground">
                {t(`settings.tabs.${definition.tab}`)}
              </p>
              <SettingItem definition={definition} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
