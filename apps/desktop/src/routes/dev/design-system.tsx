import { createFileRoute, notFound } from "@tanstack/react-router";
import { z } from "zod";

import { cornerRadii } from "@/lib/appearance";
import { devPagesEnabled } from "@/lib/devPages";
import { themeModes } from "@/lib/theme";

import { DesignSystemPage } from "@/dev/DesignSystemPage";
import { useSettings } from "@/features/settings/useSettings";

const searchSchema = z.object({
  theme: z.enum(themeModes).catch("system"),
  // The app's own, unless the address asks for one.
  cornerRadius: z.enum(cornerRadii).optional().catch(undefined),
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
  const { theme, cornerRadius, zoom } = Route.useSearch();
  const navigate = Route.useNavigate();
  const app = useSettings().appearance;

  return (
    <DesignSystemPage
      theme={theme}
      appTheme={app.theme}
      cornerRadius={cornerRadius ?? app.cornerRadius}
      appCornerRadius={app.cornerRadius}
      zoom={zoom}
      onThemeChange={(next) => {
        void navigate({ search: (previous) => ({ ...previous, theme: next }) });
      }}
      onCornerRadiusChange={(next) => {
        void navigate({ search: (previous) => ({ ...previous, cornerRadius: next }) });
      }}
      onZoomChange={(next) => {
        void navigate({ search: (previous) => ({ ...previous, zoom: next }) });
      }}
    />
  );
}
