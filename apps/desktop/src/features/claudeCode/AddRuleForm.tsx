import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { ErrorNote } from "@/components/ErrorNote";
import { OpensInPlace } from "@/components/OpensInPlace";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  commands,
  type PermissionBehavior,
  type Project,
  type RuleAdded,
  type SettingsScope,
} from "@/ipc/bindings";
import { toAppError } from "@/lib/errors";

/** The lists a rule can go in, in the order they are offered. */
export const ruleBehaviors = [
  "allow",
  "ask",
  "deny",
] as const satisfies readonly PermissionBehavior[];

/** The places a rule can go, in the order they are offered; the first is the default (ADR 0079). */
const folderPlaces = ["local", "user", "project"] as const satisfies readonly SettingsScope[];

type Place = (typeof folderPlaces)[number];

/** The Playground has only the person's own file. */
const playgroundPlaces = ["user"] as const satisfies readonly Place[];

/** A rule to add: its text, its list and where it goes. */
interface Wanted {
  rule: string;
  behavior: PermissionBehavior;
  place: Place;
}

/** What the person typed became: added, already there, or refused with why. */
interface Outcome {
  rule: string;
  added: RuleAdded;
}

/**
 * Add rule (ADR 0079): the rule's text, its list (Allow, Ask or Deny) and where it goes: For you,
 * in this project (the local file, the default), For you, in every project (the user file), or For
 * everyone in this project (the project file, a shared one). The Playground offers only the user
 * file. The project and local files are written once `trusted` says the project is trusted. A
 * malformed rule is refused with why; one already in that list and file is not added twice.
 */
export function AddRuleForm({
  projectId,
  project,
  trusted,
  onAdded,
}: {
  projectId: string;
  project: Project | undefined;
  /** Whether a rule may be written to `scope`'s file, asking for trust first when it must. */
  trusted: (scope: SettingsScope) => Promise<boolean>;
  onAdded: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const places: readonly Place[] = project?.kind === "folder" ? folderPlaces : playgroundPlaces;
  const [text, setText] = useState("");
  const [behavior, setBehavior] = useState<PermissionBehavior>("allow");
  const [place, setPlace] = useState<Place>(places[0] ?? "user");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const add = useMutation({
    mutationFn: (wanted: Wanted) =>
      commands.addClaudePermissionRule(projectId, wanted.behavior, wanted.rule, wanted.place),
    onSuccess: (added, { rule }) => {
      setOutcome({ rule, added });
      if (added.kind === "added") {
        setText("");
        onAdded();
      }
    },
  });
  // Each place's line has its own key, so the translations can be found and checked.
  const details: Record<Place, string> = {
    local: t("claudeCode.permissions.add.places.localDetail"),
    user: t("claudeCode.permissions.add.places.userDetail"),
    project: t("claudeCode.permissions.add.places.projectDetail"),
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const rule = text.trim();
    if (rule === "") return;
    const wanted = { rule, behavior, place };
    void trusted(place).then((yes) => {
      if (yes) add.mutate(wanted);
    });
  };

  return (
    <form
      aria-label={t("claudeCode.permissions.add.label")}
      className="flex flex-col gap-4 rounded-lg border border-border p-4"
      onSubmit={submit}
    >
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-rule`} className="text-sm font-medium">
          {t("claudeCode.permissions.add.rule")}
        </label>
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {t("claudeCode.permissions.add.ruleHint")}
        </p>
        <Input
          id={`${id}-rule`}
          aria-describedby={`${id}-hint`}
          className="font-mono"
          value={text}
          placeholder="Bash(npm test)"
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            setText(event.target.value);
            setOutcome(null);
          }}
        />
      </div>
      <div className="flex flex-col gap-2">
        <p id={`${id}-list`} className="text-sm font-medium">
          {t("claudeCode.permissions.add.list")}
        </p>
        <RadioGroup
          value={behavior}
          aria-labelledby={`${id}-list`}
          className="flex flex-wrap gap-x-6 gap-y-2"
          onValueChange={(value) => {
            const chosen = ruleBehaviors.find((candidate) => candidate === value);
            if (chosen) setBehavior(chosen);
          }}
        >
          {ruleBehaviors.map((choice) => (
            <div key={choice} className="flex items-center gap-2">
              <RadioGroupItem id={`${id}-${choice}`} value={choice} />
              <label htmlFor={`${id}-${choice}`} className="text-sm">
                {t(`claudeCode.permissions.behaviors.${choice}.title`)}
              </label>
            </div>
          ))}
        </RadioGroup>
      </div>
      <div className="flex flex-col gap-2">
        <p id={`${id}-where`} className="text-sm font-medium">
          {t("claudeCode.permissions.add.where")}
        </p>
        <RadioGroup
          value={place}
          aria-labelledby={`${id}-where`}
          onValueChange={(value) => {
            const chosen = places.find((candidate) => candidate === value);
            if (chosen) setPlace(chosen);
          }}
        >
          {places.map((choice) => (
            <div key={choice} className="flex items-start gap-3 py-1">
              <RadioGroupItem id={`${id}-${choice}`} value={choice} className="mt-0.5" />
              <label
                htmlFor={`${id}-${choice}`}
                className="flex min-w-0 flex-col gap-0.5 wrap-anywhere"
              >
                <span className="text-sm">{t(`claudeCode.permissions.add.places.${choice}`)}</span>
                <span className="text-xs text-muted-foreground">{details[choice]}</span>
              </label>
            </div>
          ))}
        </RadioGroup>
      </div>
      {behavior === "allow" && place === "project" ? (
        <p className="text-xs text-muted-foreground">
          {t("claudeCode.permissions.add.projectAllow")}
        </p>
      ) : null}
      <div>
        <Button type="submit" disabled={add.isPending || text.trim() === ""}>
          {t("claudeCode.permissions.add.label")}
        </Button>
      </div>
      {add.isError ? <ErrorNote error={toAppError(add.error)} className="text-sm" /> : null}
      <OutcomeLine outcome={outcome} />
    </form>
  );
}

/** What became of the rule last added: a line to read, or why it was refused. */
function OutcomeLine({ outcome }: { outcome: Outcome | null }) {
  const { t } = useTranslation();
  if (outcome === null) return null;
  const { rule, added } = outcome;
  switch (added.kind) {
    case "added": {
      return (
        <p role="status" className="text-sm text-muted-foreground">
          {t("claudeCode.permissions.add.added", { rule })}
        </p>
      );
    }
    case "alreadyThere": {
      return (
        <p role="status" className="text-sm text-muted-foreground">
          {t("claudeCode.permissions.add.alreadyThere", { rule })}
        </p>
      );
    }
    case "refused": {
      return (
        <OpensInPlace role="alert" className="text-sm text-destructive">
          {t(`claudeCode.permissions.add.problems.${added.problem}`)}
        </OpensInPlace>
      );
    }
  }
  return null;
}
