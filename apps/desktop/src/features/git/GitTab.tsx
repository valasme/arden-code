import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { ErrorNote } from "@/components/ErrorNote";
import { Button } from "@/components/ui/button";
import { commands, type GitCliDetection } from "@/ipc/bindings";
import { gitClisQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";

/** A button to the program's page, for one that is not installed. */
function HowToInstall({ found, name }: { found: GitCliDetection; name: string }) {
  const { t } = useTranslation();
  if (found.installed) return null;

  return (
    <div>
      <Button
        variant="outline"
        size="sm"
        aria-label={t("settings.git.installLabel", { name })}
        onClick={() => {
          commands.openLink(found.installUrl, false).catch((error: unknown) => {
            showErrorToast(toAppError(error));
          });
        }}
      >
        {t("settings.git.install")}
      </Button>
    </div>
  );
}

/** A program Arden Code looks for, under a heading of the level that follows the one above it. */
function GitCliRow({ found, heading: Heading }: { found: GitCliDetection; heading: "h2" | "h3" }) {
  const { t } = useTranslation();
  const name = t(`settings.git.names.${found.cli}`);

  return (
    <section
      aria-labelledby={`git-cli-${found.cli}`}
      className="flex flex-col gap-2 border-b border-border px-4 py-3 last:border-b-0"
    >
      <div className="flex items-center justify-between gap-4">
        <Heading id={`git-cli-${found.cli}`} className="text-sm font-medium">
          {name}
        </Heading>
        <span className="text-xs font-medium">
          {found.installed ? t("settings.git.installed") : t("settings.git.notInstalled")}
        </span>
      </div>
      {found.installed ? (
        <dl className="text-xs">
          <div className="flex gap-2 py-0.5">
            <dt className="w-20 shrink-0 text-muted-foreground">{t("settings.git.version")}</dt>
            <dd className="tabular-nums">{found.version ?? t("settings.git.versionUnknown")}</dd>
          </div>
          {found.signedIn === null ? null : (
            <div className="flex gap-2 py-0.5">
              <dt className="w-20 shrink-0 text-muted-foreground">{t("settings.git.account")}</dt>
              <dd>{found.signedIn ? t("settings.git.signedIn") : t("settings.git.signedOut")}</dd>
            </div>
          )}
          <div className="flex gap-2 py-0.5">
            <dt className="w-20 shrink-0 text-muted-foreground">{t("settings.git.path")}</dt>
            <dd className="min-w-0 break-all">
              <code>{found.path}</code>
            </dd>
          </div>
        </dl>
      ) : (
        <p className="text-xs text-muted-foreground">{t("settings.git.notFound", { name })}</p>
      )}
      {found.installed && found.signedIn === false ? (
        <p className="text-xs text-muted-foreground">
          {t("settings.git.howToSignIn", { program: found.cli })}
        </p>
      ) : null}
      <HowToInstall found={found} name={name} />
    </section>
  );
}

/**
 * Settings → Git (#227): whether Git and the host CLIs are installed, and whether each host CLI is
 * signed in. It only looks; it changes nothing. What Arden Code found after it started is shown,
 * and Look again looks afresh. Every host CLI is shown, whatever the projects' remotes are.
 */
export function GitTab() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data, error, isFetching } = useQuery(gitClisQuery);
  const [looking, setLooking] = useState(false);
  const lookAgain = () => {
    setLooking(true);
    commands
      .detectGitClis(true)
      .then((found) => {
        queryClient.setQueryData(gitClisQuery.queryKey, found);
      })
      .catch((failure: unknown) => {
        showErrorToast(toAppError(failure));
      })
      .finally(() => {
        setLooking(false);
      });
  };
  const git = data?.filter((found) => found.cli === "git") ?? [];
  const hosts = data?.filter((found) => found.cli !== "git") ?? [];

  const failure = error ? toAppError(error) : undefined;

  return (
    <div>
      <p className="mb-4 text-sm text-muted-foreground">{t("settings.git.description")}</p>
      {failure ? <ErrorNote error={failure} className="py-2 text-sm" /> : null}
      {data === undefined && !error ? (
        <output className="block py-4 text-sm text-muted-foreground">
          {t("settings.git.looking")}
        </output>
      ) : null}
      {data ? (
        <>
          <div className="rounded-lg border border-border">
            {git.map((found) => (
              <GitCliRow key={found.cli} found={found} heading="h2" />
            ))}
          </div>
          <section aria-labelledby="code-hosts" className="mt-6">
            <h2 id="code-hosts" className="mb-2 text-sm font-medium">
              {t("settings.git.codeHosts")}
            </h2>
            <div className="rounded-lg border border-border">
              {hosts.map((found) => (
                <GitCliRow key={found.cli} found={found} heading="h3" />
              ))}
            </div>
          </section>
        </>
      ) : null}
      <div className="pt-4">
        <Button variant="outline" disabled={isFetching || looking} onClick={lookAgain}>
          {t("settings.git.lookAgain")}
        </Button>
      </div>
    </div>
  );
}
