import { createFileRoute, notFound } from "@tanstack/react-router";
import { z } from "zod";

import { devPagesEnabled } from "@/lib/devPages";
import { themeModes } from "@/lib/theme";

import { DesignSystemPage } from "@/dev/DesignSystemPage";
import { useSettings } from "@/features/settings/useSettings";

const searchSchema = z.object({
  theme: z.enum(themeModes).catch("system"),
  zoom: z.union([z.literal(1), z.literal(1.5), z.literal(2)]).catch(1),
});

export const Route = createFileRoute("/dev/design-system")({
  validateSearch: searchSchema,
  // This page exists while developing and in debug builds, never in a release.
  beforeLoad: () => {
    if (!devPagesEnabled) throw notFound();
  },
  component: DesignSystemRoute,
});

function DesignSystemRoute() {
  const { theme, zoom } = Route.useSearch();
  const navigate = Route.useNavigate();
  const appTheme = useSettings().appearance.theme;

  return (
    <DesignSystemPage
      theme={theme}
      appTheme={appTheme}
      zoom={zoom}
      onThemeChange={(next) => {
        void navigate({ search: (previous) => ({ ...previous, theme: next }) });
      }}
      onZoomChange={(next) => {
        void navigate({ search: (previous) => ({ ...previous, zoom: next }) });
      }}
    />
  );
}
