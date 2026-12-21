import { PlusIcon, XIcon } from "lucide-react";
import {
  type FocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  checkShortcut,
  formatShortcut,
  sameShortcut,
  shortcutFromEvent,
  type ShortcutProblem,
} from "@/features/commands/shortcuts";
import {
  commandDefinitions,
  definitionOf,
  effectiveShortcuts,
  MAX_SHORTCUTS_PER_COMMAND,
  type CommandDefinition,
  type CommandId,
} from "@/features/commands/registry";

import { matchesSearch } from "@/lib/search";
import { useAssignShortcut, useRemoveShortcut, useResetShortcuts } from "./useShortcuts";
import { useSettings } from "./useSettings";

/** Where a recorded shortcut goes: in place of one of a command's shortcuts, or after them. */
interface Target {
  command: CommandId;
  replacing: string | undefined;
}

/**
 * What the tab is doing. Only one thing at a time: while a change is being saved, nothing else can
 * start, and the keys pressed meanwhile record nothing (#307).
 */
type Step =
  | { kind: "idle" }
  | {
      kind: "recording";
      target: Target;
      problem?: { problem: ShortcutProblem; shortcut: string };
    }
  | { kind: "conflict"; target: Target; shortcut: string; other: CommandId }
  | { kind: "resetConflict"; command: CommandId; shortcut: string; other: CommandId }
  /** Saving a change to one command, or with no command, a reset of them all. */
  | { kind: "saving"; command: CommandId | undefined };

const idle: Step = { kind: "idle" };

/** A command as the tab shows it. */
function described(
  definition: CommandDefinition,
  label: string,
  shortcuts: readonly string[],
  changed: Partial<Record<string, readonly string[]>>,
) {
  return { ...definition, label, shortcuts, modified: definition.id in changed };
}

const chipId = (command: CommandId, shortcut: string) => `shortcut-${command}-${shortcut}`;
const addId = (command: CommandId) => `shortcut-${command}-add`;
const rowId = (command: CommandId) => `shortcut-row-${command}`;
const resetId = (command: CommandId) => `reset-${command}`;
const searchId = "shortcut-search";
const recorderId = ({ command, replacing }: Target) =>
  replacing === undefined ? addId(command) : chipId(command, replacing);

const chipClass =
  "rounded-sm border border-border bg-muted px-1.5 py-0.5 font-sans text-xs hover:bg-border disabled:opacity-60 forced-colors:hover:outline forced-colors:hover:outline-1";

/** The command of whatever the tab is doing, so its row shows the notice. */
const commandOf = (step: Step): CommandId | undefined => {
  if (step.kind === "recording" || step.kind === "conflict") return step.target.command;
  if (step.kind === "resetConflict" || step.kind === "saving") return step.command;
  return undefined;
};

/**
 * Settings → Keyboard: every command with its shortcuts. Clicking a shortcut records a new one, with
 * the keys pressed while that button has the focus. Shortcuts the system keeps, that edit text, or
 * that another command already has are flagged before they are saved, and Rust checks them again
 * when it saves them, each change in one go (ADR 0102).
 */
export function KeyboardTab() {
  const { t } = useTranslation();
  const changed = useSettings().keyboard.shortcuts;
  const assignShortcut = useAssignShortcut();
  const removeShortcut = useRemoveShortcut();
  const resetShortcuts = useResetShortcuts();
  const [query, setQuery] = useState("");
  const [step, setStep] = useState<Step>(idle);
  // The step as of now, for key presses that come before the tab draws again.
  const stepNow = useRef<Step>(idle);
  // Each save's number: an answer to an older one changes nothing on screen.
  const latest = useRef(0);
  // Where the focus goes once the tab has drawn after a change: the first of these on screen.
  const focusWanted = useRef<readonly string[] | undefined>(undefined);
  const choices = useRef<HTMLDivElement>(null);

  const go = (next: Step, focus?: readonly string[]) => {
    stepNow.current = next;
    focusWanted.current = focus;
    setStep(next);
  };

  const commands = commandDefinitions.map((definition) =>
    described(definition, t(definition.labelKey), effectiveShortcuts(definition, changed), changed),
  );
  const named = (id: CommandId) => commands.find((command) => command.id === id)?.label ?? id;
  const shortcutsOf = (id: CommandId) =>
    commands.find((command) => command.id === id)?.shortcuts ?? [];
  // The command other than `except` that has the shortcut now: Rust asks the same (ADR 0102).
  const holderOf = (shortcut: string, except: CommandId) =>
    commands.find(
      (command) =>
        command.id !== except &&
        command.shortcuts.some((existing) => sameShortcut(existing, shortcut)),
    )?.id;

  const visible = commands.filter((command) =>
    matchesSearch(
      { label: command.label, description: command.shortcuts.map(formatShortcut).join(" ") },
      query,
    ),
  );

  /**
   * Saves one change. Nothing else starts until it is answered; then the focus goes to the first
   * of `focus` that is on screen, or on a failure, the tab goes back to `failed`.
   */
  const save = async (
    command: CommandId | undefined,
    change: () => Promise<unknown>,
    focus: readonly string[],
    failed: Step,
    focusOnFailure: readonly string[],
  ) => {
    latest.current += 1;
    const request = latest.current;
    go({ kind: "saving", command });
    try {
      await change();
      if (request !== latest.current) return;
      go(idle, command === undefined ? focus : [...focus, rowId(command)]);
    } catch {
      // The person was told, with the error code, and nothing changed.
      if (request !== latest.current) return;
      go(failed, command === undefined ? focusOnFailure : [...focusOnFailure, rowId(command)]);
    }
  };

  const assign = (target: Target, shortcut: string, take: boolean) =>
    save(
      target.command,
      () => assignShortcut.mutateAsync({ ...target, shortcut, take }),
      [chipId(target.command, shortcut)],
      { kind: "recording", target },
      [recorderId(target)],
    );

  const remove = (command: CommandId, shortcut: string) =>
    save(command, () => removeShortcut.mutateAsync({ command, shortcut }), [addId(command)], idle, [
      chipId(command, shortcut),
    ]);

  const reset = (command: CommandId, take: boolean) => {
    const defaults = definitionOf(command).shortcuts;
    if (!take) {
      for (const shortcut of defaults) {
        const other = holderOf(shortcut, command);
        if (other) {
          go({ kind: "resetConflict", command, shortcut, other });
          return;
        }
      }
    }
    void save(
      command,
      () => resetShortcuts.mutateAsync({ command, take }),
      [...defaults.map((shortcut) => chipId(command, shortcut)), addId(command)],
      idle,
      [addId(command)],
    );
  };

  const startRecording = (target: Target) => {
    if (stepNow.current.kind === "saving") return;
    go({ kind: "recording", target });
  };

  // Keys are recorded only while the recording button has the focus (#307).
  const onRecorderKeyDown = (event: ReactKeyboardEvent) => {
    const now = stepNow.current;
    if (now.kind !== "recording") return;
    // Tab still moves the focus, which ends the recording.
    if (event.key === "Tab" && !event.ctrlKey && !event.altKey && !event.metaKey) return;
    event.preventDefault();
    event.stopPropagation();
    // A key held down repeats; only its first press counts.
    if (event.repeat) return;
    const bare = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
    if (event.key === "Escape" && bare) {
      go(idle);
      return;
    }
    const shortcut = shortcutFromEvent(event.nativeEvent);
    if (!shortcut) return;
    const problem = checkShortcut(shortcut);
    if (problem) {
      go({ ...now, problem: { problem, shortcut } });
      return;
    }
    if (shortcutsOf(now.target.command).some((existing) => sameShortcut(existing, shortcut))) {
      go(idle);
      return;
    }
    const other = holderOf(shortcut, now.target.command);
    if (other) {
      go({ kind: "conflict", target: now.target, shortcut, other });
      return;
    }
    void assign(now.target, shortcut, false);
  };

  // Leaving the recording button for anything but its own choices ends the recording.
  const endRecordingOnLeave = (event: FocusEvent) => {
    const next = event.relatedTarget;
    if (stepNow.current.kind !== "recording") return;
    if (next instanceof Node && choices.current?.contains(next)) return;
    if (next instanceof HTMLElement && next.dataset["recorder"] !== undefined) return;
    go(idle);
  };

  // A focus asked for once, after a change: the first control that is on screen takes it.
  // It runs after every draw: the ref holds no state, so asking draws nothing by itself.
  useEffect(() => {
    const wanted = focusWanted.current;
    if (!wanted) return;
    focusWanted.current = undefined;
    const target = wanted
      .map((id) => document.getElementById(id))
      .find(
        (element): element is HTMLElement =>
          element instanceof HTMLElement && !element.hasAttribute("disabled"),
      );
    target?.focus();
  });

  const busy = step.kind === "saving";
  const anyModified = commands.some((command) => command.modified);
  const stepCommand = commandOf(step);
  const recordingTarget = step.kind === "recording" ? step.target : undefined;
  const isRecorder = (target: Target) =>
    recordingTarget?.command === target.command && recordingTarget.replacing === target.replacing;

  const notice = (command: (typeof commands)[number]) => {
    if (stepCommand !== command.id) return null;
    let said: string;
    let actions: ReactNode = null;
    let actionsName = t("settings.keyboard.recordingChoices", { command: command.label });
    const cancel = (
      <Button
        size="sm"
        variant="outline"
        // The recording button keeps the focus while the pointer is down on Cancel.
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        onBlur={endRecordingOnLeave}
        onClick={() => {
          const target = stepNow.current.kind === "recording" ? stepNow.current.target : undefined;
          go(idle, target ? [recorderId(target)] : undefined);
        }}
      >
        {t("settings.keyboard.cancel")}
      </Button>
    );
    switch (step.kind) {
      case "recording":
        said = step.problem
          ? t(`settings.keyboard.problems.${step.problem.problem}`, {
              shortcut: formatShortcut(step.problem.shortcut),
            })
          : t("settings.keyboard.recording");
        actions = cancel;
        break;
      case "conflict": {
        const { target, shortcut } = step;
        said = t("settings.keyboard.conflict", {
          shortcut: formatShortcut(shortcut),
          command: named(step.other),
        });
        actionsName = t("settings.keyboard.choices", { shortcut: formatShortcut(shortcut) });
        actions = (
          <>
            <Button
              size="sm"
              onClick={() => {
                void assign(target, shortcut, true);
              }}
            >
              {t("settings.keyboard.replace")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                go(idle, [recorderId(target)]);
              }}
            >
              {t("settings.keyboard.cancel")}
            </Button>
          </>
        );
        break;
      }
      case "resetConflict": {
        const { shortcut } = step;
        said = t("settings.keyboard.resetConflict", {
          shortcut: formatShortcut(shortcut),
          command: named(step.other),
        });
        actionsName = t("settings.keyboard.choices", { shortcut: formatShortcut(shortcut) });
        actions = (
          <>
            <Button
              size="sm"
              onClick={() => {
                reset(command.id, true);
              }}
            >
              {t("settings.keyboard.resetAnyway")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                go(idle, [resetId(command.id)]);
              }}
            >
              {t("settings.keyboard.cancel")}
            </Button>
          </>
        );
        break;
      }
      case "saving":
        said = t("settings.keyboard.saving");
        break;
      case "idle":
        return null;
    }
    return (
      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {/* Only the words are announced; the buttons sit beside them (F-304). */}
        <output className="block">{said}</output>
        {actions ? (
          <div
            ref={choices}
            role="group"
            aria-label={actionsName}
            className="flex flex-wrap items-center gap-2"
          >
            {actions}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Input
          id={searchId}
          className="min-w-32 flex-1"
          type="search"
          aria-label={t("settings.keyboard.search.label")}
          placeholder={t("settings.keyboard.search.placeholder")}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
        <Button
          variant="outline"
          disabled={!anyModified || busy}
          onClick={() => {
            void save(
              undefined,
              () => resetShortcuts.mutateAsync({ command: undefined, take: false }),
              [searchId],
              idle,
              [searchId],
            );
          }}
        >
          {t("settings.keyboard.resetAll")}
        </Button>
        {step.kind === "saving" && step.command === undefined ? (
          <output className="text-xs text-muted-foreground">{t("settings.keyboard.saving")}</output>
        ) : null}
      </div>

      {visible.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("settings.keyboard.empty")}</p>
      ) : (
        // A narrow window scrolls the table sideways, not the whole page.
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-muted-foreground">
                <th scope="col" className="py-1 text-start font-medium">
                  {t("settings.keyboard.command")}
                </th>
                <th scope="col" className="py-1 text-start font-medium">
                  {t("settings.keyboard.shortcuts")}
                </th>
              </tr>
            </thead>
            <tbody>
              {visible.map((command) => {
                const adding = { command: command.id, replacing: undefined };
                return (
                  <tr key={command.id} className="border-t border-border align-top">
                    <th
                      scope="row"
                      id={rowId(command.id)}
                      // Where the focus goes when the control it was on is gone.
                      tabIndex={-1}
                      className="py-2 pe-4 text-start font-normal"
                    >
                      {command.label}
                    </th>
                    <td className="py-2">
                      <div className="flex flex-wrap items-center gap-2">
                        {command.shortcuts.length === 0 ? (
                          <span className="text-xs text-muted-foreground">
                            {t("settings.keyboard.none")}
                          </span>
                        ) : null}
                        {command.shortcuts.map((shortcut) => {
                          const here = { command: command.id, replacing: shortcut };
                          const active = isRecorder(here);
                          return (
                            <span key={shortcut} className="flex items-center">
                              <button
                                type="button"
                                id={chipId(command.id, shortcut)}
                                className={chipClass}
                                disabled={busy}
                                data-recorder={active ? "" : undefined}
                                // The name holds what the chip shows (WCAG 2.5.3).
                                aria-label={
                                  active
                                    ? t("settings.keyboard.pressKeysFor", {
                                        command: command.label,
                                      })
                                    : t("settings.keyboard.change", {
                                        shortcut: formatShortcut(shortcut),
                                        command: command.label,
                                      })
                                }
                                aria-pressed={active}
                                onClick={() => {
                                  if (!active) startRecording(here);
                                }}
                                onKeyDown={active ? onRecorderKeyDown : undefined}
                                onBlur={active ? endRecordingOnLeave : undefined}
                              >
                                {active
                                  ? t("settings.keyboard.pressKeys")
                                  : formatShortcut(shortcut)}
                              </button>
                              <button
                                type="button"
                                className="grid size-6 place-items-center rounded-sm hover:bg-muted disabled:opacity-60"
                                disabled={busy}
                                aria-label={t("settings.keyboard.remove", {
                                  shortcut: formatShortcut(shortcut),
                                  command: command.label,
                                })}
                                onClick={() => {
                                  void remove(command.id, shortcut);
                                }}
                              >
                                <XIcon aria-hidden className="size-3" />
                              </button>
                            </span>
                          );
                        })}
                        {command.shortcuts.length < MAX_SHORTCUTS_PER_COMMAND ? (
                          <button
                            type="button"
                            id={addId(command.id)}
                            className="grid size-6 place-items-center rounded-sm hover:bg-muted disabled:opacity-60"
                            disabled={busy}
                            data-recorder={isRecorder(adding) ? "" : undefined}
                            aria-label={
                              isRecorder(adding)
                                ? t("settings.keyboard.pressKeysFor", { command: command.label })
                                : t("settings.keyboard.add", { command: command.label })
                            }
                            aria-pressed={isRecorder(adding)}
                            onClick={() => {
                              if (!isRecorder(adding)) startRecording(adding);
                            }}
                            onKeyDown={isRecorder(adding) ? onRecorderKeyDown : undefined}
                            onBlur={isRecorder(adding) ? endRecordingOnLeave : undefined}
                          >
                            {isRecorder(adding) ? (
                              <span className="px-1 text-xs">
                                {t("settings.keyboard.pressKeys")}
                              </span>
                            ) : (
                              <PlusIcon aria-hidden className="size-3" />
                            )}
                          </button>
                        ) : null}
                        {command.modified ? (
                          <Button
                            id={resetId(command.id)}
                            variant="ghost"
                            size="sm"
                            disabled={busy}
                            aria-label={t("settings.keyboard.resetRow", { command: command.label })}
                            onClick={() => {
                              reset(command.id, false);
                            }}
                          >
                            {t("settings.resetButton")}
                          </Button>
                        ) : null}
                      </div>
                      {notice(command)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
