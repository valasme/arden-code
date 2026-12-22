import { queryOptions, useQuery } from "@tanstack/react-query";
import { useDeferredValue, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Logo } from "@/components/brand/Logo";
import { ErrorNote } from "@/components/ErrorNote";
import { OpensInPlace } from "@/components/OpensInPlace";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { writeClipboard } from "@/lib/clipboard";
import { commands, type ProjectPage } from "@/ipc/bindings";
import { appInfoQuery, systemInfoQuery, updateStatusQuery } from "@/ipc/queries";
import { restartToUpdate } from "@/features/updates/restartToUpdate";
import { useDisclosure } from "@/lib/disclosure";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";

import licenseText from "../../../../../LICENSE?raw";
import { matchesSearch } from "@/lib/search";

function openPage(page: ProjectPage) {
  commands.openProjectPage(page).catch((error: unknown) => {
    showErrorToast(toAppError(error));
  });
}

/**
 * One line of the "about this build" list: what it is, and its value, which goes under it when the
 * column is too narrow for both.
 */
function Fact({ label, value }: { label: string; value: string | undefined }) {
  return (
    <div className="flex flex-wrap gap-x-2 py-1 text-sm">
      <dt className="w-28 max-w-full shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words tabular-nums">{value ?? "…"}</dd>
    </div>
  );
}

/**
 * The packages the app is built with and the license and notice files each ships (F-201). Both are
 * generated (`pnpm licenses:build`) and are read only when the section is first opened, the
 * notices only when a package's license is (F-371): together they are about a megabyte.
 */
const loadLicenses = () => import("./licenses.gen.json").then((module) => module.default);

const licensesQuery = queryOptions({
  queryKey: ["openSourceLicenses"],
  queryFn: loadLicenses,
  staleTime: Infinity,
  gcTime: Infinity,
});

const noticesQuery = queryOptions({
  queryKey: ["openSourceNotices"],
  queryFn: (): Promise<Record<string, string>> =>
    import("./notices.gen.json").then((module) => module.default),
  staleTime: Infinity,
  gcTime: Infinity,
});

type ListedPackage = Awaited<ReturnType<typeof loadLicenses>>[number];

/** How many packages are drawn at once; more are drawn when the person asks for them. */
const page = 100;

/** A package's license, which opens on the license and notice files it ships, word for word. */
function LicenseText({ item }: { item: ListedPackage }) {
  const { t } = useTranslation();
  const [opened, setOpened] = useState(false);
  const disclosure = useDisclosure();
  const { data: texts, error } = useQuery({ ...noticesQuery, enabled: opened });

  if (item.notices.length === 0) {
    return (
      <>
        {item.license}
        <span className="block text-muted-foreground">{t("settings.about.openSource.noFile")}</span>
      </>
    );
  }

  return (
    <details
      {...disclosure}
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true);
      }}
    >
      <summary>{item.license}</summary>
      {texts
        ? item.notices.map((notice) => (
            <div key={notice.file} className="mt-2">
              <p className="font-medium">{notice.file}</p>
              <pre className="mt-1 text-xs whitespace-pre-wrap">{texts[notice.text]}</pre>
            </div>
          ))
        : null}
      {error ? <ErrorNote error={toAppError(error)} /> : null}
      {opened && !texts && !error ? (
        <p role="status" className="mt-2 text-muted-foreground">
          {t("settings.about.openSource.reading")}
        </p>
      ) : null}
    </details>
  );
}

function OpenSourceLicenses() {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(page);
  const [opened, setOpened] = useState(false);
  const disclosure = useDisclosure();
  const { data: packages, error } = useQuery({ ...licensesQuery, enabled: opened });
  // Typing stays quick in a list of some 700 packages: the list follows a moment later.
  const searched = useDeferredValue(query);
  const matching = useMemo(
    () =>
      (packages ?? []).filter((item) =>
        matchesSearch(
          { label: item.name, description: `${item.license} ${item.version}` },
          searched,
        ),
      ),
    [packages, searched],
  );
  const left = matching.length - shown;

  return (
    <details
      {...disclosure}
      className="border-b border-border py-4"
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true);
      }}
    >
      <summary className="text-sm font-medium">{t("settings.about.openSource.title")}</summary>
      {error ? <ErrorNote error={toAppError(error)} /> : null}
      {opened && !packages && !error ? (
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          {t("settings.about.openSource.reading")}
        </p>
      ) : null}
      {packages ? (
        <>
          <p className="mt-2 text-xs text-muted-foreground">
            {t("settings.about.openSource.description", { count: packages.length })}
          </p>
          <Input
            type="search"
            className="my-2"
            aria-label={t("settings.about.openSource.search")}
            placeholder={t("settings.about.openSource.search")}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setShown(page);
            }}
          />
          <table className="w-full text-xs">
            <thead>
              <tr className="text-start text-muted-foreground">
                <th scope="col" className="py-1 text-start font-medium">
                  {t("settings.about.openSource.package")}
                </th>
                <th scope="col" className="py-1 text-start font-medium">
                  {t("settings.about.openSource.license")}
                </th>
              </tr>
            </thead>
            <tbody>
              {matching.slice(0, shown).map((item) => (
                <tr
                  key={`${item.kind}-${item.name}-${item.version}`}
                  className="border-t border-border align-top"
                >
                  <td className="py-1 pe-2 break-all">
                    {item.name} <span className="text-muted-foreground">{item.version}</span>
                  </td>
                  <td className="py-1">
                    <LicenseText item={item} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {left > 0 ? (
            <Button
              variant="outline"
              className="mt-2"
              onClick={() => {
                setShown((count) => count + page);
              }}
            >
              {t("settings.about.openSource.more", { count: Math.min(page, left) })}
            </Button>
          ) : null}
          {matching.length === 0 ? (
            <p className="mt-2 text-xs text-muted-foreground">
              {t("settings.about.openSource.none")}
            </p>
          ) : null}
        </>
      ) : null}
    </details>
  );
}

/** About: what is running, where it came from, and what it is built with. */
export function AboutTab() {
  const { t } = useTranslation();
  const appQuery = useQuery(appInfoQuery);
  const systemQuery = useQuery(systemInfoQuery);
  const { data: app } = appQuery;
  const { data: system } = systemQuery;
  const { data: update } = useQuery(updateStatusQuery);
  // A failed read says why and offers to read again, rather than leaving the details at "…".
  const failure = appQuery.error ?? systemQuery.error;
  const reading = !failure && (appQuery.isPending || systemQuery.isPending);
  const readAgain = () => {
    if (appQuery.isError) appQuery.refetch().catch(() => {});
    if (systemQuery.isError) systemQuery.refetch().catch(() => {});
  };

  const copySystemInfo = () => {
    if (!app || !system) return;
    const text = t("settings.about.systemInfoTemplate", {
      name: app.name,
      version: app.version,
      commit: app.commit,
      date: app.buildDate,
      systemName: system.systemName,
      system: system.system,
      webEngineName: system.webEngineName,
      webEngine: system.webEngine,
    });
    writeClipboard(text)
      .then(() => {
        toast.success(t("settings.about.copied"));
      })
      .catch((error: unknown) => {
        showErrorToast(toAppError(error));
      });
  };

  const [checking, setChecking] = useState(false);
  const checkForUpdates = () => {
    setChecking(true);
    commands
      .checkForUpdates()
      .then((result) => {
        const message = t(`settings.about.checkForUpdates.${result}`);
        if (result === "ready") {
          toast.success(message, {
            action: {
              label: t("settings.about.checkForUpdates.restart"),
              onClick: restartToUpdate,
            },
          });
        } else if (result === "upToDate") toast.success(message);
        else toast.info(message);
      })
      .catch((error: unknown) => {
        showErrorToast(toAppError(error));
      })
      .finally(() => {
        setChecking(false);
      });
  };

  return (
    <div>
      <div className="flex items-center gap-4 py-4">
        <Logo className="h-10 w-auto" />
      </div>

      <dl className="border-b border-border pb-4">
        <Fact label={t("settings.about.version")} value={app?.version} />
        <Fact
          label={t("settings.about.build")}
          value={
            app
              ? t("settings.about.buildValue", { commit: app.commit, date: app.buildDate })
              : undefined
          }
        />
        {/* Product names, which are not translated: Windows and WebView2, or Linux and WebKitGTK. */}
        <Fact label={system?.systemName ?? t("settings.about.system")} value={system?.system} />
        <Fact
          label={system?.webEngineName ?? t("settings.about.webEngine")}
          value={system?.webEngine}
        />
      </dl>
      {reading ? (
        <p role="status" className="py-2 text-sm text-muted-foreground">
          {t("settings.about.reading")}
        </p>
      ) : null}
      {failure ? (
        <OpensInPlace className="flex flex-col items-start gap-2 border-b border-border py-4 text-sm">
          <ErrorNote error={toAppError(failure)} />
          <Button variant="outline" onClick={readAgain}>
            {t("settings.about.readAgain")}
          </Button>
        </OpensInPlace>
      ) : null}

      <div className="flex flex-wrap gap-2 border-b border-border py-4">
        <Button variant="outline" disabled={!app || !system} onClick={copySystemInfo}>
          {t("settings.about.copy")}
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            commands.openBugReport().catch((error: unknown) => {
              showErrorToast(toAppError(error));
            });
          }}
        >
          {t("settings.about.reportBug")}
        </Button>
        {/* The status bar can be hidden, so an update that is ready can be installed here too. */}
        {update?.state === "ready" ? (
          <Button onClick={restartToUpdate}>
            {t("settings.about.restartToUpdate", { version: update.version })}
          </Button>
        ) : null}
        <Button variant="outline" disabled={checking} onClick={checkForUpdates}>
          {checking
            ? t("settings.about.checkForUpdates.checking")
            : t("settings.about.checkForUpdates.button")}
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            openPage("releases");
          }}
        >
          {t("settings.about.releaseNotes")}
        </Button>
      </div>

      <section aria-labelledby="privacy-heading" className="border-b border-border py-4">
        <h2 id="privacy-heading" className="text-sm font-medium">
          {t("settings.about.privacy.title")}
        </h2>
        <p className="mt-1 text-sm">{t("settings.about.privacy.statement")}</p>
        <p className="mt-1 text-xs text-muted-foreground">{t("settings.about.privacy.detail")}</p>
        <Button
          variant="link"
          className="h-auto px-0 text-start whitespace-normal"
          onClick={() => {
            openPage("privacy");
          }}
        >
          {t("settings.about.privacy.read")}
        </Button>
      </section>

      <section aria-labelledby="license-heading" className="border-b border-border py-4">
        <h2 id="license-heading" className="text-sm font-medium">
          {t("settings.about.license")}
        </h2>
        <pre className="mt-2 text-xs whitespace-pre-wrap">{licenseText.trim()}</pre>
      </section>

      <p className="border-b border-border py-4 text-sm">{t("settings.about.notAffiliated")}</p>

      <OpenSourceLicenses />
    </div>
  );
}
