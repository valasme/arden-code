import { Link } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";

import { sidebarRow, sidebarTab } from "@/components/layout/sidebarRow";
import { SidebarTabName, SidebarTabs } from "@/components/layout/SidebarTabs";
import { Input } from "@/components/ui/input";
import { useClaudeCodePageStore } from "@/state/claudeCodePage";
import { useSettingsPageStore } from "@/state/settingsPage";

import { claudeCodeTabs } from "./tabs";

/**
 * What the sidebar shows on the Claude Code page, in place of the projects, as on the Plugins page
 * (ADR 0079): Back to the last page outside it, the page's search, and the tabs, each on the
 * project the page shows.
 */
export function ClaudeCodeNav() {
  const { t } = useTranslation();
  const query = useClaudeCodePageStore((state) => state.query);
  const setQuery = useClaudeCodePageStore((state) => state.setQuery);
  const returnTo = useSettingsPageStore((state) => state.returnTo);

  // A search belongs to one visit to the page.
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
        <span className="truncate">{t("claudeCode.back")}</span>
      </Link>
      <Input
        type="search"
        className="my-2 h-7 bg-background dark:bg-background"
        aria-label={t("claudeCode.search.label")}
        placeholder={t("claudeCode.search.placeholder")}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
        }}
      />
      <SidebarTabs label={t("claudeCode.tabsLabel")} tabs={claudeCodeTabs}>
        {(tab) => (
          <Link
            to="/claude/$tab"
            params={{ tab }}
            search={(previous) => previous}
            className={sidebarTab}
          >
            {({ isActive }) => (
              <SidebarTabName tab={tab} open={isActive}>
                {t(`claudeCode.tabs.${tab}`)}
              </SidebarTabName>
            )}
          </Link>
        )}
      </SidebarTabs>
    </>
  );
}
