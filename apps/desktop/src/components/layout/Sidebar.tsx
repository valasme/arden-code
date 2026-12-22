import { Link, useRouterState } from "@tanstack/react-router";
import { BlocksIcon, SettingsIcon, SquareTerminalIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ClaudeCodeNav } from "@/features/claudeCode/ClaudeCodeNav";
import { firstClaudeCodeTab } from "@/features/claudeCode/tabs";
import { ArchivedLink } from "@/features/sessions/ArchivedLink";
import { SessionsNav } from "@/features/sessions/SessionsNav";
import { PluginsNav } from "@/features/plugins/PluginsNav";
import { firstPluginsTab } from "@/features/plugins/tabs";
import { SettingsNav } from "@/features/settings/SettingsNav";
import { isClaudeCodePage } from "@/state/claudeCodePage";
import { isPluginsPage } from "@/state/pluginsPage";
import { isSettingsPage } from "@/state/settingsPage";

import { ShortcutHint } from "./ShortcutHint";
import { sidebarRow } from "./sidebarRow";

/**
 * Projects and their sessions, with the ways into Plugins, the Claude Code page and Settings. On a
 * settings page, the Plugins page or the Claude Code page it shows that page's tabs instead, so the
 * window never has two sidebars (ADR 0032, ADR 0053, ADR 0079).
 */
export function Sidebar({ hidden }: { hidden: boolean }) {
  const { t } = useTranslation();
  const inSettings = useRouterState({ select: (state) => isSettingsPage(state.location.pathname) });
  const inPlugins = useRouterState({ select: (state) => isPluginsPage(state.location.pathname) });
  const inClaudeCode = useRouterState({
    select: (state) => isClaudeCodePage(state.location.pathname),
  });

  return (
    <aside
      data-area="sidebar"
      aria-label={t("regions.sidebar")}
      hidden={hidden}
      // An icon keeps its size where a row has little room, and the row's words give way (#400).
      className="@container/sidebar flex h-full min-w-0 flex-col bg-sidebar text-sidebar-foreground [&_svg]:shrink-0"
    >
      {inSettings || inPlugins || inClaudeCode ? (
        <div className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto p-2">
          {inSettings ? <SettingsNav /> : inPlugins ? <PluginsNav /> : <ClaudeCodeNav />}
        </div>
      ) : (
        // Every place the sidebar leads to is in its navigation, the ones at its foot too (F-305).
        <nav aria-label={t("sidebar.navigation")} className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto p-2">
            <SessionsNav />
          </div>
          <div className="flex flex-col gap-px border-t border-sidebar-border p-2">
            <ArchivedLink />
            <Link to="/plugins/$tab" params={{ tab: firstPluginsTab }} className={sidebarRow}>
              <BlocksIcon aria-hidden className="size-4 text-muted-foreground" strokeWidth={1.5} />
              <span className="truncate">{t("sidebar.plugins")}</span>
              <ShortcutHint command="plugins.open" />
            </Link>
            <Link to="/claude/$tab" params={{ tab: firstClaudeCodeTab }} className={sidebarRow}>
              <SquareTerminalIcon
                aria-hidden
                className="size-4 text-muted-foreground"
                strokeWidth={1.5}
              />
              <span className="truncate">{t("sidebar.claudeCode")}</span>
              <ShortcutHint command="claudeCode.open" />
            </Link>
            <Link to="/settings/$tab" params={{ tab: "general" }} className={sidebarRow}>
              <SettingsIcon
                aria-hidden
                className="size-4 text-muted-foreground"
                strokeWidth={1.5}
              />
              <span className="truncate">{t("sidebar.settings")}</span>
              <ShortcutHint command="settings.open" />
            </Link>
          </div>
        </nav>
      )}
    </aside>
  );
}
