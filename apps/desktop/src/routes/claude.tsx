import { createFileRoute, Outlet } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { PageHeader } from "@/components/PageHeader";
import { ClaudeCodeProjectMenu } from "@/features/claudeCode/ClaudeCodeProjectMenu";

const searchSchema = z.object({
  /** The project the page shows, when one was asked for, as by `/memory` in a session. */
  project: z.string().optional().catch(undefined),
  /** The Skills tab by tokens, largest first, as `/skill-doctor` opens it. */
  sort: z.literal("tokens").optional().catch(undefined),
});

export const Route = createFileRoute("/claude")({
  validateSearch: searchSchema,
  component: ClaudeCodeLayout,
});

/**
 * The Claude Code page (ADR 0079): laid out like the Plugins page, a centered column that scrolls
 * by itself, its search and tabs in the sidebar, and under the title the message box's project
 * menu, for the project whose configuration it shows.
 */
function ClaudeCodeLayout() {
  const { t } = useTranslation();

  return (
    <main className="h-full overflow-y-auto [scrollbar-gutter:stable]">
      <div className="mx-auto max-w-[48rem] px-6 pt-8 pb-12">
        <PageHeader title={t("claudeCode.title")} description={t("claudeCode.description")} />
        <div className="-mt-2 mb-6 flex">
          <ClaudeCodeProjectMenu />
        </div>
        <Outlet />
      </div>
    </main>
  );
}
