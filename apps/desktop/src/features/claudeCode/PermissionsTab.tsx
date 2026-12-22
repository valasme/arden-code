import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId } from "react";
import { useTranslation } from "react-i18next";

import { ErrorNote } from "@/components/ErrorNote";
import { RowList } from "@/components/RowList";
import { Button } from "@/components/ui/button";
import { useTrustGate } from "@/features/sessions/useTrustGate";
import {
  commands,
  type PermissionBehavior,
  type PermissionRule,
  type SettingsScope,
} from "@/ipc/bindings";
import { claudePermissionRulesQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";
import { matchesSearch } from "@/lib/search";
import { useClaudeCodePageStore } from "@/state/claudeCodePage";

import { AddRuleForm, ruleBehaviors } from "./AddRuleForm";
import { BrokenSettingsFiles, useOpenSettingsFile } from "./SettingsFiles";
import { useClaudeCodeProject } from "./useClaudeCodeProject";
import { useReadOnFocus } from "./useReadOnFocus";

/**
 * One rule: its text, its scope and file, and Remove, which a managed rule has not. An allow rule
 * of the project file says it waits for Claude Code's own trust.
 */
function RuleRow({
  rule,
  onRemove,
}: {
  rule: PermissionRule;
  onRemove: (rule: PermissionRule) => void;
}) {
  const { t } = useTranslation();
  const scope = t(`claudeCode.scopes.${rule.scope}`);

  return (
    <div className="flex items-center gap-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <code className="font-mono text-sm break-all">{rule.rule}</code>
        <p className="text-xs break-all text-muted-foreground">{`${scope} · ${rule.path}`}</p>
        {rule.behavior === "allow" && rule.scope === "project" ? (
          <p className="text-xs text-muted-foreground">
            {t("claudeCode.permissions.projectAllow")}
          </p>
        ) : null}
      </div>
      {rule.scope === "managed" ? null : (
        <Button
          variant="outline"
          size="sm"
          aria-label={t("claudeCode.permissions.removeLabel", { rule: rule.rule, scope })}
          onClick={() => {
            onRemove(rule);
          }}
        >
          {t("claudeCode.permissions.remove")}
        </Button>
      )}
    </div>
  );
}

/** The rules of one behavior, under its name. */
function BehaviorRules({
  behavior,
  rules,
  shows,
  onRemove,
}: {
  behavior: PermissionBehavior;
  rules: PermissionRule[];
  /** Whether the search lets a rule show. */
  shows: (rule: PermissionRule) => boolean;
  onRemove: (rule: PermissionRule) => void;
}) {
  const { t } = useTranslation();
  const heading = useId();

  return (
    <section aria-labelledby={heading} className="flex flex-col gap-2">
      <div>
        <h2 id={heading} className="text-sm font-medium">
          {t(`claudeCode.permissions.behaviors.${behavior}.title`)}
        </h2>
        <p className="text-xs text-muted-foreground">
          {t(`claudeCode.permissions.behaviors.${behavior}.description`)}
        </p>
      </div>
      {/* Each rule is listed once for its file and list, so these keys are unique. */}
      <RowList
        label={t(`claudeCode.permissions.behaviors.${behavior}.label`)}
        rows={rules}
        keyOf={(rule) => `${rule.path}#${rule.rule}`}
        shows={shows}
      >
        {(rule) => <RuleRow rule={rule} onRemove={onRemove} />}
      </RowList>
      {rules.some(shows) ? null : (
        <p className="text-sm text-muted-foreground peer-not-empty:hidden">
          {rules.length === 0
            ? t(`claudeCode.permissions.behaviors.${behavior}.empty`)
            : t("claudeCode.permissions.noMatch")}
        </p>
      )}
    </section>
  );
}

/**
 * The Permissions tab (ADR 0079), as Claude Code's own `/permissions`: the allow, ask and deny
 * rules Claude Code reads in the project, from the user, project, local and managed settings
 * files, each with its file. A settings file that does not parse is listed as broken, with Open
 * file. It reads again when it opens, on a project change and on window focus.
 */
export function PermissionsTab() {
  const { t } = useTranslation();
  const { projectId, project } = useClaudeCodeProject();
  const search = useClaudeCodePageStore((state) => state.query);
  const rules = useQuery(claudePermissionRulesQuery(projectId));
  useReadOnFocus(rules.refetch);
  const open = useOpenSettingsFile(projectId);
  const { ask, dialog } = useTrustGate();
  const queryClient = useQueryClient();
  const readAgain = () =>
    queryClient.invalidateQueries({ queryKey: claudePermissionRulesQuery(projectId).queryKey });
  const remove = useMutation({
    mutationFn: (rule: PermissionRule) =>
      commands.removeClaudePermissionRule(projectId, rule.behavior, rule.rule, rule.path),
    onError: (error) => {
      showErrorToast(toAppError(error));
    },
    onSettled: readAgain,
  });
  // The project and local files are written only for a trusted project, as Plugins' install.
  const trustedFor = async (scope: SettingsScope) =>
    scope === "user" || project?.kind !== "folder" || project.trusted || (await ask(project));
  const removeRule = (rule: PermissionRule) => {
    void trustedFor(rule.scope).then((trusted) => {
      if (trusted) remove.mutate(rule);
    });
  };

  const data = rules.data;
  const shows = (rule: PermissionRule) =>
    matchesSearch(
      {
        label: rule.rule,
        description: `${t(`claudeCode.scopes.${rule.scope}`)} ${rule.path}`,
      },
      search,
    );

  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-muted-foreground">{t("claudeCode.permissions.intro")}</p>
      <AddRuleForm
        key={projectId}
        projectId={projectId}
        project={project}
        trusted={trustedFor}
        onAdded={() => void readAgain()}
      />
      {rules.isError ? <ErrorNote error={toAppError(rules.error)} className="text-sm" /> : null}
      {data && data.broken.length > 0 ? (
        <BrokenSettingsFiles files={data.broken} onOpen={open} />
      ) : null}
      {data === undefined
        ? rules.isPending && (
            <p className="text-sm text-muted-foreground">{t("claudeCode.permissions.reading")}</p>
          )
        : ruleBehaviors.map((behavior) => (
            <BehaviorRules
              // Another project's rules are another list, not a change in this one.
              key={`${projectId} ${behavior}`}
              behavior={behavior}
              rules={data.rules.filter((rule) => rule.behavior === behavior)}
              shows={shows}
              onRemove={removeRule}
            />
          ))}
      {dialog}
    </div>
  );
}
