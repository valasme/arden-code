import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { ErrorNote } from "@/components/ErrorNote";
import { RowList } from "@/components/RowList";
import { buttonVariants } from "@/components/ui/button";
import { RadioGroup, RadioGroupButton } from "@/components/ui/radio-group";
import { PluginsProblem } from "@/features/plugins/PluginsProblem";
import { useUnavailableAgents } from "@/features/sessions/useUnavailableAgents";
import { useFormatters } from "@/features/settings/useFormatters";
import { type AppError, commands, type Skill, type SkillState } from "@/ipc/bindings";
import { agentsQuery, claudeSkillsQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";
import { matchesSearch } from "@/lib/search";
import { useClaudeCodePageStore } from "@/state/claudeCodePage";

import { BrokenSettingsFiles, useOpenSettingsFile } from "./SettingsFiles";
import { useClaudeCodeProject } from "./useClaudeCodeProject";
import { useReadOnFocus } from "./useReadOnFocus";

/** The states a skill can be turned to, in the order they are offered (ADR 0079). */
const choices = ["on", "nameOnly", "off"] as const satisfies readonly SkillState[];

/**
 * The plugin a skill comes with, or null for one that isn't a plugin's. Claude Code names a
 * plugin's skill `plugin:skill`, which gives the plugin when it doesn't name it.
 */
function pluginOf(skill: Skill): string | null {
  if (skill.source !== "plugin") return null;
  return skill.plugin ?? skill.name.split(":")[0] ?? skill.name;
}

/**
 * The skills by what each costs in the listing, largest first. Those that aren't listed cost
 * nothing, so they come last; skills that cost the same keep Claude Code's order.
 */
function byTokens(skills: readonly Skill[]): Skill[] {
  return skills.toSorted((a, b) => (b.tokens ?? -1) - (a.tokens ?? -1));
}

/** Where a skill comes from, as the tab shows it: a plugin's by the plugin's name. */
function useSourceName() {
  const { t } = useTranslation();
  return (skill: Skill) => {
    const plugin = pluginOf(skill);
    return plugin === null
      ? t(`claudeCode.skills.sources.${skill.source}`)
      : t("claudeCode.skills.plugin", { name: plugin });
  };
}

/**
 * One skill: its name, where it comes from, what it costs in the listing, and On, Name only and
 * Off. A skill only the person may run, set in a terminal, has none of the three chosen. A
 * plugin's skill goes with its plugin, which the Plugins page turns on and off; one the person's
 * organization sets cannot be changed here.
 */
function SkillRow({
  skill,
  onChoose,
}: {
  skill: Skill;
  onChoose: (skill: Skill, state: SkillState) => void;
}) {
  const { t } = useTranslation();
  const formatters = useFormatters();
  const sourceName = useSourceName();
  const plugin = pluginOf(skill);
  // Managed settings stand over the local file, which is all the tab writes.
  const setByOrganization = skill.setIn === "managed";
  const cost =
    skill.tokens === null
      ? t("claudeCode.skills.notListed")
      : t("claudeCode.skills.tokens", { tokens: formatters.tokens(skill.tokens) });

  return (
    <div className="flex items-center gap-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <code className="font-mono text-sm break-all">{skill.name}</code>
        <p className="text-xs text-muted-foreground">{`${sourceName(skill)} · ${cost}`}</p>
        {skill.state === "userInvocableOnly" ? (
          <p className="text-xs text-muted-foreground">
            {t("claudeCode.skills.userOnly", { name: skill.name })}
          </p>
        ) : null}
        {plugin === null ? null : (
          <p className="text-xs text-muted-foreground">
            {t("claudeCode.skills.withPlugin", { name: plugin })}
          </p>
        )}
        {setByOrganization ? (
          <p className="text-xs text-muted-foreground">{t("claudeCode.skills.managed")}</p>
        ) : null}
      </div>
      {plugin === null ? (
        <RadioGroup
          aria-label={t("claudeCode.skills.stateLabel", { name: skill.name })}
          className="flex w-auto shrink-0 flex-wrap gap-0 narrow:shrink"
          disabled={setByOrganization}
          value={skill.state === "userInvocableOnly" ? "" : skill.state}
          onValueChange={(next) => {
            const chosen = choices.find((choice) => choice === next);
            if (chosen) onChoose(skill, chosen);
          }}
        >
          {choices.map((choice) => (
            <RadioGroupButton key={choice} value={choice}>
              {t(`claudeCode.skills.states.${choice}`)}
            </RadioGroupButton>
          ))}
        </RadioGroup>
      ) : (
        <Link
          to="/plugins/$tab"
          params={{ tab: "installed" }}
          aria-label={t("claudeCode.skills.openPluginLabel", { name: plugin })}
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          {t("claudeCode.skills.openPlugin")}
        </Link>
      )}
    </div>
  );
}

/** What the tab says without Claude Code: what Plugins says (ADR 0079). */
const notInstalled: AppError = {
  code: "ARD-AGT-007",
  messageKey: "errors.ARD-AGT-007",
  details: null,
};

/**
 * The Skills tab (ADR 0079), as Claude Code's own `/skills`: every skill Claude Code lists to
 * Claude in the project, with where it comes from and what it costs on every turn, and what the
 * whole listing costs. On, Name only and Off write the skill's state to `skillOverrides`, and the
 * running sessions of the project reload their skills. Without Claude Code, it says how to install
 * it, as Plugins does, and reads nothing.
 */
export function SkillsTab() {
  const { t } = useTranslation();
  const detection = useQuery(agentsQuery);
  const missing = useUnavailableAgents().includes("claude");

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">{t("claudeCode.skills.intro")}</p>
      {missing ? (
        <PluginsProblem error={notInstalled} />
      ) : detection.isPending ? null : (
        <ProjectSkills />
      )}
    </div>
  );
}

/**
 * The skills of the project and what the listing costs, and the settings files that do not parse,
 * with Open file. It reads again when it opens, on a project change, on window focus and after a
 * change.
 */
function ProjectSkills() {
  const { t } = useTranslation();
  const formatters = useFormatters();
  const { projectId, project } = useClaudeCodeProject();
  const search = useClaudeCodePageStore((state) => state.query);
  const sort = useSearch({ from: "/claude", select: (params) => params.sort });
  const sourceName = useSourceName();
  const skills = useQuery(claudeSkillsQuery(projectId));
  useReadOnFocus(skills.refetch);
  const open = useOpenSettingsFile(projectId);
  const queryClient = useQueryClient();
  const readAgain = () =>
    queryClient.invalidateQueries({ queryKey: claudeSkillsQuery(projectId).queryKey });
  const choose = useMutation({
    mutationFn: ({ name, state }: { name: string; state: SkillState }) =>
      commands.setClaudeSkillState(projectId, name, state),
    onError: (error) => {
      showErrorToast(toAppError(error));
    },
    onSettled: readAgain,
  });

  const data = skills.data;
  const listing = data?.listing ?? null;
  // Claude Code is started in a project only once it is trusted, since it runs its hooks.
  const untrusted = project?.kind === "folder" && !project.trusted;
  const listed = data?.skills ?? [];
  const shows = (skill: Skill) =>
    matchesSearch({ label: skill.name, description: sourceName(skill) }, search);

  return (
    <>
      {project?.kind === "playground" ? (
        <p className="text-sm text-muted-foreground">{t("claudeCode.skills.playground")}</p>
      ) : null}
      {listing ? (
        <div className="flex flex-col gap-1 text-sm">
          <p>{t("claudeCode.skills.total", { tokens: formatters.tokens(listing.tokens) })}</p>
          {listing.included < listing.total ? (
            <p className="text-muted-foreground">
              {t("claudeCode.skills.notFit", {
                count: listing.total - listing.included,
                total: listing.total,
              })}
            </p>
          ) : null}
        </div>
      ) : null}
      {skills.isError ? <ErrorNote error={toAppError(skills.error)} className="text-sm" /> : null}
      {data && data.broken.length > 0 ? (
        <BrokenSettingsFiles files={data.broken} onOpen={open} />
      ) : null}
      {data === undefined ? (
        skills.isPending ? (
          <p className="text-sm text-muted-foreground">{t("claudeCode.skills.reading")}</p>
        ) : null
      ) : listing === null ? (
        <p className="text-sm text-muted-foreground">
          {untrusted ? t("claudeCode.skills.untrusted") : t("claudeCode.skills.notCounted")}
        </p>
      ) : (
        <>
          <RowList
            // Another project's skills are another list, not a change in this one.
            key={projectId}
            label={t("claudeCode.skills.label")}
            rows={sort === "tokens" ? byTokens(listed) : listed}
            keyOf={(skill) => skill.name}
            shows={shows}
            sort={sort}
          >
            {(skill) => (
              <SkillRow
                skill={skill}
                onChoose={(chosen, state) => {
                  choose.mutate({ name: chosen.name, state });
                }}
              />
            )}
          </RowList>
          {listed.some(shows) ? null : (
            <p className="text-sm text-muted-foreground peer-not-empty:hidden">
              {listed.length === 0 ? t("claudeCode.skills.empty") : t("claudeCode.skills.noMatch")}
            </p>
          )}
        </>
      )}
    </>
  );
}
