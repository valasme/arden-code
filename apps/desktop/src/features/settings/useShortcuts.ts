import { commands } from "@/ipc/bindings";

import { useSavedBy } from "./useSettings";

/** What gives a command a shortcut. Rust checks it against every command's shortcuts again. */
export interface Assignment {
  command: string;
  /** The shortcut it takes the place of, or nothing to add it after the command's others. */
  replacing: string | undefined;
  shortcut: string;
  /** Whether to take the shortcut from the command that has it, in the same change. */
  take: boolean;
}

/**
 * Gives a command a shortcut: one change in Rust, which takes it from another command too when
 * asked to, or changes nothing (ADR 0102).
 */
export function useAssignShortcut() {
  return useSavedBy(({ command, replacing, shortcut, take }: Assignment) =>
    commands.assignShortcut(command, replacing ?? null, shortcut, take),
  );
}

/** Takes one shortcut away from a command. */
export function useRemoveShortcut() {
  return useSavedBy(({ command, shortcut }: { command: string; shortcut: string }) =>
    commands.removeShortcut(command, shortcut),
  );
}

/**
 * Gives one command, or with `undefined` every command, its default shortcuts again. With `take`, a
 * command that has one of those defaults now loses it in the same change.
 */
export function useResetShortcuts() {
  return useSavedBy(({ command, take }: { command: string | undefined; take: boolean }) =>
    commands.resetShortcuts(command ?? null, take),
  );
}
