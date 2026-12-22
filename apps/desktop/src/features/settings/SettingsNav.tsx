import { Link } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";

import { sidebarRow, sidebarTab } from "@/components/layout/sidebarRow";
import { SidebarTabName, SidebarTabs } from "@/components/layout/SidebarTabs";
import { Input } from "@/components/ui/input";
import { useSettingsPageStore } from "@/state/settingsPage";

import { settingsTabs } from "./tabs";

/**
 * What the sidebar shows on a settings page, in place of the projects (ADR 0032): Back to the last
 * page outside Settings, the settings search, and the tabs.
 */
export function SettingsNav() {
  const { t } = useTranslation();
  const query = useSettingsPageStore((state) => state.query);
  const setQuery = useSettingsPageStore((state) => state.setQuery);
  const returnTo = useSettingsPageStore((state) => state.returnTo);

  // A search belongs to one visit to Settings.
  useEffect(
    () => () => {
      setQuery("");
    },
    [setQuery],
  );

  return (
    <>
      <Link to={returnTo} className={sidebarRow}>
        <ArrowLeftIcon aria-hidden className="size-4 text-muted-foreground" strokeWidth={1.5} />
        <span className="truncate">{t("settings.back")}</span>
      </Link>
      <Input
        type="search"
        className="my-2 h-7 bg-background dark:bg-background"
        aria-label={t("settings.search.label")}
        placeholder={t("settings.search.placeholder")}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
        }}
      />
      <SidebarTabs label={t("settings.tabsLabel")} tabs={settingsTabs}>
        {(tab) => (
          <Link to="/settings/$tab" params={{ tab }} className={sidebarTab}>
            {({ isActive }) => (
              <SidebarTabName tab={tab} open={isActive}>
                {t(`settings.tabs.${tab}`)}
              </SidebarTabName>
            )}
          </Link>
        )}
      </SidebarTabs>
    </>
  );
}
