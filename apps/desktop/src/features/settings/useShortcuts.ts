import { commands } from "@/ipc/bindings";

import { useSavedBy } from "./useSettings";

/** Saves the shortcuts of one command. Rust checks them again and answers with what it kept. */
export function useSetShortcuts() {
  return useSavedBy(({ command, shortcuts }: { command: string; shortcuts: readonly string[] }) =>
    commands.setShortcuts(command, [...shortcuts]),
  );
}

/** Gives one command, or with `undefined` every command, its default shortcuts again. */
export function useResetShortcuts() {
  return useSavedBy((command: string | undefined) => commands.resetShortcuts(command ?? null));
}
