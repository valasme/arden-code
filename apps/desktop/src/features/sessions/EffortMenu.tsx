import { ChartNoAxesColumnIncreasingIcon, LightbulbIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { DropdownMenuCheckboxItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import type { Effort } from "@/ipc/bindings";

import { allEfforts } from "./claudeCatalog";
import { ChoiceMenu, type ChoiceOption } from "./ChoiceMenu";

/**
 * The effort Claude Code runs for `chosen` on a model that takes only `levels`: the highest of them
 * at or below it, else the lowest, or none for a model with no effort.
 */
function effortRun(chosen: Effort, levels: readonly Effort[]): Effort | null {
  const rank = allEfforts.indexOf(chosen);
  return levels.findLast((level) => allEfforts.indexOf(level) <= rank) ?? levels[0] ?? null;
}

/**
 * The effort of a Claude session, beside its model (ADR 0041): Default, which is Claude Code's own
 * setting, or the efforts the model takes, Low to Max (ADR 0042). It can change between messages.
 * It ends with the Ultrathink switch, for the next message.
 */
export function EffortMenu({
  effort,
  levels = allEfforts,
  modelName,
  disabled = false,
  ultrathink,
  onUltrathink,
  onChoose,
}: {
  /** The session's effort, or null for Default. */
  effort: Effort | null;
  /** The efforts the session's model takes. None for a model that has no effort. */
  levels?: readonly Effort[];
  /** The name of the session's model, for saying it does not take an effort. */
  modelName?: string | undefined;
  disabled?: boolean;
  /** Whether the next message carries the word ultrathink (ADR 0042). */
  ultrathink: boolean;
  onUltrathink: (on: boolean) => void;
  onChoose: (effort: Effort | null) => void;
}) {
  const { t } = useTranslation();
  // Each name has its own key, so the translations can be found and checked.
  const names: Record<Effort, string> = {
    low: t("sessions.effortMenu.low"),
    medium: t("sessions.effortMenu.medium"),
    high: t("sessions.effortMenu.high"),
    extraHigh: t("sessions.effortMenu.extraHigh"),
    max: t("sessions.effortMenu.max"),
  };

  // A chosen effort that the model does not take stays chosen and visible, marked with what Claude
  // Code runs instead: the highest effort the model takes at or below it, or none.
  const runs = effort === null || levels.includes(effort) ? undefined : effortRun(effort, levels);
  const model = modelName ?? t("sessions.choiceMenu.default");
  const notTaken =
    runs === undefined
      ? undefined
      : runs === null
        ? t("sessions.effortMenu.noEffort", { model })
        : t("sessions.effortMenu.notTaken", { model, runs: names[runs] });

  return (
    <ChoiceMenu
      icon={ChartNoAxesColumnIncreasingIcon}
      label={(name) =>
        runs === undefined
          ? t("sessions.effortMenu.label", { effort: name })
          : runs === null
            ? t("sessions.effortMenu.labelNoEffort", { effort: name })
            : t("sessions.effortMenu.labelRuns", { effort: name, runs: names[runs] })
      }
      options={allEfforts
        .filter((value) => levels.includes(value) || value === effort)
        .map((value): ChoiceOption<Effort> =>
          value === effort && notTaken
            ? { value, name: names[value], hint: notTaken }
            : { value, name: names[value] },
        )}
      value={effort}
      disabled={disabled}
      onChoose={onChoose}
      extra={
        <>
          <DropdownMenuSeparator />
          <DropdownMenuCheckboxItem
            checked={ultrathink}
            // The menu stays open, so the switch can be seen to change.
            onSelect={(event) => {
              event.preventDefault();
            }}
            onCheckedChange={onUltrathink}
          >
            <LightbulbIcon aria-hidden strokeWidth={1.5} />
            <span className="flex flex-col">
              <span>{t("sessions.effortMenu.ultrathink")}</span>
              <span className="text-xs text-muted-foreground">
                {t("sessions.effortMenu.ultrathinkHint")}
              </span>
            </span>
          </DropdownMenuCheckboxItem>
        </>
      }
    />
  );
}
