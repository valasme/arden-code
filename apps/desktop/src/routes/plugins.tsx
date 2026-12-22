import { createFileRoute, Outlet } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { Page, PageTab } from "@/components/Page";
import { PageHeader } from "@/components/PageHeader";

export const Route = createFileRoute("/plugins")({
  component: PluginsLayout,
});

/**
 * The Plugins page (ADR 0053): like Settings, its search and tabs are in the sidebar. A line under
 * the title says what plugins bring.
 */
function PluginsLayout() {
  const { t } = useTranslation();

  return (
    <Page>
      <PageHeader title={t("plugins.title")} description={t("plugins.description")} focusable />
      <PageTab>
        <Outlet />
      </PageTab>
    </Page>
  );
}
