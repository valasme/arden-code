import { useQuery, useQueryClient } from "@tanstack/react-query";
import { TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { ErrorNote } from "@/components/ErrorNote";
import { Button } from "@/components/ui/button";
import { SettingsList } from "@/features/settings/SettingsList";
import { useFormatters } from "@/features/settings/useFormatters";
import { Fact } from "@/features/settings/Fact";
import { useSettings } from "@/features/settings/useSettings";
import { commands, type Detection, type UsageWindow } from "@/ipc/bindings";
import { agentsQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";
import { useMovingNumber } from "@/lib/useMovingNumber";

import { useShownUsage } from "./useUsageLimits";

/**
 * A button to the agent's page, saying how to install it when it is missing or how to update it
 * when it is too old. An agent that is ready has nothing to do, so it gets no button.
 */
function NextStep({ agent, name }: { agent: Detection; name: string }) {
  const { t } = useTranslation();
  const step = agent.installed ? (agent.tooOld ? "update" : undefined) : "install";
  if (step === undefined) return null;

  return (
    <div>
      <Button
        variant="outline"
        size="sm"
        aria-label={t(`settings.agents.${step}Label`, { name })}
        onClick={() => {
          commands.openLink(agent.installUrl, false).catch((error: unknown) => {
            showErrorToast(toAppError(error));
          });
        }}
      >
        {t(`settings.agents.${step}`)}
      </Button>
    </div>
  );
}

/**
 * The 5-hour and weekly limits Claude Code reports, with when each resets, or why there are none
 * (ADR 0043). Nothing before Claude Code has answered.
 */
function UsageRows() {
  const { t } = useTranslation();
  const { limits, windows, now } = useShownUsage();
  const shown = useSettings().agents.showUsageLimits;

  if (!shown) return null;
  if (limits.report === "notForThisSignIn" || limits.report === "unsupported") {
    return (
      <Fact name={t("settings.agents.usage.label")}>
        {t(`settings.agents.usage.${limits.report}`)}
      </Fact>
    );
  }
  return windows.map((window) => (
    <Fact key={window.kind} name={t(`settings.agents.usage.${window.kind}`)}>
      <UsageFigure window={window} now={now} />
    </Fact>
  ));
}

/** What is used of one limit, which counts to its new value (ADR 0110), and when it resets. */
function UsageFigure({ window, now }: { window: UsageWindow; now: Date }) {
  const { t } = useTranslation();
  const formatters = useFormatters();
  const percent = useMovingNumber(window.percent);
  if (window.resetsAt === null) return t("settings.agents.usage.percent", { percent });
  const time = formatters.resetTime(new Date(window.resetsAt), now);
  return t("settings.agents.usage.percentAndReset", { percent, time });
}

function AgentRow({ agent }: { agent: Detection }) {
  const { t } = useTranslation();
  const name = t(`settings.agents.names.${agent.cli}`);

  return (
    <section
      aria-labelledby={`agent-${agent.cli}`}
      className="flex flex-col gap-2 border-b border-border px-4 py-3 last:border-b-0"
    >
      <div className="flex items-center justify-between gap-4">
        <h2 id={`agent-${agent.cli}`} className="text-sm font-medium">
          {name}
        </h2>
        <span className="text-xs font-medium">
          {agent.installed ? t("settings.agents.installed") : t("settings.agents.notInstalled")}
        </span>
      </div>
      {agent.installed ? (
        <dl className="text-xs">
          <Fact name={t("settings.agents.version")}>
            {agent.version ?? t("settings.agents.versionUnknown")}
          </Fact>
          {agent.minimumVersion === null ? null : (
            <Fact name={t("settings.agents.minimum")}>
              {t("settings.agents.minimumValue", { version: agent.minimumVersion })}
            </Fact>
          )}
          {agent.signedIn === null ? null : (
            <Fact name={t("settings.agents.account")}>
              {agent.signedIn ? t("settings.agents.signedIn") : t("settings.agents.signedOut")}
            </Fact>
          )}
          {agent.cli === "claude" ? <UsageRows /> : null}
          <Fact name={t("settings.agents.path")} path>
            {agent.path}
          </Fact>
        </dl>
      ) : (
        <p className="text-xs text-muted-foreground">{t("settings.agents.notFound", { name })}</p>
      )}
      {agent.installed && agent.tooOld ? (
        <p className="flex items-start gap-2 text-xs">
          <TriangleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0" strokeWidth={1.5} />
          {t("settings.agents.tooOld")}
        </p>
      ) : null}
      {agent.installed && agent.signedIn === false ? (
        <p className="text-xs text-muted-foreground">{t("settings.agents.howToSignIn")}</p>
      ) : null}
      <NextStep agent={agent} name={name} />
    </section>
  );
}

/**
 * Settings → Agents: which agent programs are installed, and whether Claude Code can work (ADR 0039).
 * It only looks; it changes nothing. What Arden Code found after it started is shown, and Look
 * again looks afresh.
 */
export function AgentsTab() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { data, error, isFetching } = useQuery(agentsQuery);
  const [looking, setLooking] = useState(false);
  const lookAgain = () => {
    setLooking(true);
    commands
      .detectAgents(true)
      .then((found) => {
        queryClient.setQueryData(agentsQuery.queryKey, found);
      })
      .catch((failure: unknown) => {
        showErrorToast(toAppError(failure));
      })
      .finally(() => {
        setLooking(false);
      });
    // The usage limits too, which Claude Code is asked for afresh (ADR 0043).
    commands.refreshUsageLimits(false).catch((failure: unknown) => {
      showErrorToast(toAppError(failure));
    });
  };

  const failure = error ? toAppError(error) : undefined;

  return (
    <div>
      <p className="mb-4 text-sm text-muted-foreground">{t("settings.agents.description")}</p>
      {failure ? <ErrorNote error={failure} className="py-2 text-sm" /> : null}
      {data === undefined && !error ? (
        <output className="block py-4 text-sm text-muted-foreground">
          {t("settings.agents.looking")}
        </output>
      ) : null}
      {data ? (
        <div className="rounded-lg border border-border">
          {data.map((agent) => (
            <AgentRow key={agent.cli} agent={agent} />
          ))}
        </div>
      ) : null}
      <div className="mt-4">
        <SettingsList tab="agents" />
      </div>
      <div className="pt-4">
        <Button variant="outline" disabled={isFetching || looking} onClick={lookAgain}>
          {t("settings.agents.lookAgain")}
        </Button>
      </div>
    </div>
  );
}
