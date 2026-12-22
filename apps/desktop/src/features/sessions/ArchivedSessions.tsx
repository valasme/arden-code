import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { ErrorNote } from "@/components/ErrorNote";
import { OpensInPlace } from "@/components/OpensInPlace";
import { Page } from "@/components/Page";
import { PageHeader } from "@/components/PageHeader";
import { RowList } from "@/components/RowList";
import { Button } from "@/components/ui/button";
import { useFormatters } from "@/features/settings/useFormatters";
import { noSessions, sessionListQuery } from "@/ipc/queries";
import { toAppError } from "@/lib/errors";

import { useSessionActions } from "./useSessionActions";

/**
 * The archived sessions (ADR 0036), the last archived first, each with its project, the date it was
 * archived, Unarchive and Delete. Opening one shows it read-only.
 */
export function ArchivedSessions() {
  const { t } = useTranslation();
  const { date } = useFormatters();
  const { data, error, isPending, isFetching, refetch } = useQuery(sessionListQuery);
  const list = data ?? noSessions;
  const runAction = useSessionActions();

  const projectName = (projectId: string) => {
    const project = list.projects.find((listing) => listing.project.id === projectId)?.project;
    return project === undefined || project.kind === "playground"
      ? t("sessions.playground")
      : project.name;
  };

  const { archived } = list;

  return (
    <Page>
      <PageHeader
        title={t("sessions.archived.title")}
        description={t("sessions.archived.description")}
        focusable
      />
      {/* Reading, failing and having none are told apart; a list read before stays (F-254). */}
      {isPending && isFetching ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("sessions.archived.reading")}
        </p>
      ) : null}
      {error && !isFetching ? (
        <OpensInPlace className="mb-4 flex flex-col items-start gap-2 text-sm">
          <ErrorNote error={toAppError(error)} />
          <Button
            variant="outline"
            onClick={() => {
              void refetch();
            }}
          >
            {t("sessions.archived.readAgain")}
          </Button>
        </OpensInPlace>
      ) : null}
      {data === undefined ? null : (
        <RowList
          label={t("sessions.archived.title")}
          rows={archived}
          keyOf={(session) => session.id}
        >
          {(session) => {
            const titleId = `archived-${session.id}`;
            return (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <div className="flex min-w-0 flex-[1_1_12rem] flex-col gap-0.5">
                  <Link
                    id={titleId}
                    to="/session/$id"
                    params={{ id: session.id }}
                    className="truncate text-sm font-medium hover:underline"
                  >
                    {session.title ?? t("sessions.untitled")}
                  </Link>
                  <p className="text-xs text-muted-foreground">
                    {t("sessions.archived.line", {
                      project: projectName(session.projectId),
                      date: session.archivedAt ? date(new Date(session.archivedAt)) : "",
                    })}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    aria-describedby={titleId}
                    onClick={() => {
                      runAction("unarchive", session.id);
                    }}
                  >
                    {t("sessions.archived.unarchive")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-destructive"
                    aria-describedby={titleId}
                    onClick={() => {
                      runAction("delete", session.id);
                    }}
                  >
                    {t("sessions.actions.delete")}
                  </Button>
                </div>
              </div>
            );
          }}
        </RowList>
      )}
      {data !== undefined && archived.length === 0 ? (
        <p className="text-sm text-muted-foreground peer-not-empty:hidden">
          {t("sessions.archived.empty")}
        </p>
      ) : null}
    </Page>
  );
}
