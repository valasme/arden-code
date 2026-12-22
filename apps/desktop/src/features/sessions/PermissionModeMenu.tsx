import { ShieldIcon } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { PermissionMode } from "@/ipc/bindings";

import { ChoiceButton } from "./ChoiceButton";

/** The modes, in the menu's order: the digit that chooses each is its place. */
export const permissionModes: readonly PermissionMode[] = [
  "manual",
  "acceptEdits",
  "plan",
  "auto",
  "bypassPermissions",
];

/**
 * The mode after `mode`, for the Next permission mode command (ADR 0044): in the menu's order,
 * Bypass permissions only when Settings allows it, then Manual again.
 */
export function nextPermissionMode(mode: PermissionMode, bypassAllowed: boolean): PermissionMode {
  const offered = permissionModes.filter((value) => value !== "bypassPermissions" || bypassAllowed);
  return offered[(offered.indexOf(mode) + 1) % offered.length] ?? "manual";
}

/**
 * How far a Claude session's agent may go without asking (ADR 0044), after the effort: Manual,
 * Accept edits, Plan, Auto and Bypass permissions, each saying what it does, chosen by its digit
 * while the menu is open. Unlike the model, it can change while a reply runs: Claude Code takes it
 * at once. Bypass permissions stays unavailable until Settings → Agents allows it, and the button
 * takes the destructive color while the session is in it. A new mode is said politely, whoever
 * changed it: the person, the Next permission mode command, or Claude Code.
 */
export function PermissionModeMenu({
  mode,
  bypassAllowed = false,
  onChoose,
}: {
  mode: PermissionMode;
  /** Whether Settings → Agents allows Bypass permissions. */
  bypassAllowed?: boolean;
  onChoose: (mode: PermissionMode) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // Each name and line has its own key, so the translations can be found and checked.
  const names: Record<PermissionMode, string> = {
    manual: t("sessions.permissionModeMenu.manual"),
    acceptEdits: t("sessions.permissionModeMenu.acceptEdits"),
    plan: t("sessions.permissionModeMenu.plan"),
    auto: t("sessions.permissionModeMenu.auto"),
    bypassPermissions: t("sessions.permissionModeMenu.bypassPermissions"),
  };
  const hints: Record<PermissionMode, string> = {
    manual: t("sessions.permissionModeMenu.manualHint"),
    acceptEdits: t("sessions.permissionModeMenu.acceptEditsHint"),
    plan: t("sessions.permissionModeMenu.planHint"),
    auto: t("sessions.permissionModeMenu.autoHint"),
    bypassPermissions: bypassAllowed
      ? t("sessions.permissionModeMenu.bypassPermissionsHint")
      : t("sessions.permissionModeMenu.bypassPermissionsOff"),
  };
  // Said when the mode changes, not when the menu first shows.
  const [said, setSaid] = useState("");
  const shown = useRef(mode);
  const label = t("sessions.permissionModeMenu.label", { mode: names[mode] });
  useEffect(() => {
    if (shown.current === mode) return;
    shown.current = mode;
    setSaid(label);
  }, [mode, label]);
  const available = (value: PermissionMode) => value !== "bypassPermissions" || bypassAllowed;
  const choose = (value: PermissionMode) => {
    if (value !== mode && available(value)) onChoose(value);
  };
  const pickByDigit = (event: KeyboardEvent) => {
    // Only a digit on its own picks: with a modifier it is someone else's shortcut, and while
    // composing it is part of a character.
    const modified = event.ctrlKey || event.altKey || event.shiftKey || event.metaKey;
    if (modified || event.nativeEvent.isComposing || !/^[1-9]$/.test(event.key)) return;
    const picked = permissionModes[Number(event.key) - 1];
    if (picked === undefined || !available(picked)) return;
    event.preventDefault();
    setOpen(false);
    choose(picked);
  };

  return (
    <>
      <output aria-live="polite" aria-atomic="true" className="sr-only">
        {said}
      </output>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger
          // The menu takes the focus a frame after it opens: a digit typed before that comes here.
          onKeyDown={open ? pickByDigit : undefined}
          render={
            <ChoiceButton
              icon={ShieldIcon}
              value={names[mode]}
              aria-label={label}
              className={
                mode === "bypassPermissions"
                  ? "border-destructive/50 text-destructive hover:text-destructive"
                  : undefined
              }
            />
          }
        />
        <DropdownMenuContent
          align="start"
          className="max-w-[min(28rem,var(--available-width))] min-w-48"
          onKeyDown={pickByDigit}
        >
          <DropdownMenuLabel className="text-xs text-muted-foreground">
            {t("sessions.permissionModeMenu.heading")}
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={mode}
            onValueChange={(picked) => {
              const value = permissionModes.find((known) => known === picked);
              if (value) choose(value);
            }}
          >
            {permissionModes.map((value, index) => (
              <DropdownMenuRadioItem key={value} value={value} disabled={!available(value)}>
                <span className="flex min-w-0 flex-col">
                  <span data-name>{names[value]}</span>
                  <span className="text-xs text-muted-foreground">{hints[value]}</span>
                </span>
                <DropdownMenuShortcut>{index + 1}</DropdownMenuShortcut>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
