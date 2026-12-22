import { createFileRoute, Outlet } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { z } from "zod";

import { Page, PageTab } from "@/components/Page";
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
 * The Claude Code page (ADR 0079): laid out like the Plugins page, its search and tabs in the
 * sidebar, and under the title the message box's project menu, for the project whose configuration
 * it shows.
 */
function ClaudeCodeLayout() {
  const { t } = useTranslation();

  return (
    <Page>
      <PageHeader
        title={t("claudeCode.title")}
        description={t("claudeCode.description")}
        focusable
      />
      <div className="-mt-2 mb-6 flex">
        <ClaudeCodeProjectMenu />
      </div>
      <PageTab>
        <Outlet />
      </PageTab>
    </Page>
  );
}
