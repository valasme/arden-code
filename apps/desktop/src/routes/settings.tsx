import { createFileRoute, Outlet } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { Page, PageTab } from "@/components/Page";
import { searchStatus, SettingsSearchResults } from "@/features/settings/SettingsSearchResults";
import { useSettingsPageStore } from "@/state/settingsPage";

export const Route = createFileRoute("/settings")({
  component: SettingsLayout,
});

/**
 * The Settings page, its search and tabs in the sidebar. While something is typed in the search,
 * the results from every tab take the place of the tab. A status, there all along so a screen
 * reader hears it change, says how many settings match (#327).
 */
function SettingsLayout() {
  const { t } = useTranslation();
  const query = useSettingsPageStore((state) => state.query);
  const searching = query.trim() !== "";

  return (
    <Page>
      <PageTab>{searching ? <SettingsSearchResults query={query} /> : <Outlet />}</PageTab>
      <p role="status" className="sr-only">
        {searchStatus(query, t)}
      </p>
    </Page>
  );
}
