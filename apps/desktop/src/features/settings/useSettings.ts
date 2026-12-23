import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { commands, type SettingChange, type SettingKey, type Settings } from "@/ipc/bindings";
import { defaultSettings } from "@/ipc/defaults.gen";
import { settingsQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";

import { beginChange, endChange, previewChange } from "./changes";

/** The settings now. Until Rust has answered, the defaults. */
export function useSettings(): Settings {
  return useQuery(settingsQuery).data ?? defaultSettings;
}

/** Saves a change, shown from now on and taken back when it fails, which the person is told. */
async function saveChange(client: QueryClient, change: SettingChange, slider: object) {
  await client.cancelQueries({ queryKey: settingsQuery.queryKey });
  const ticket = beginChange(client, change, slider);
  try {
    endChange(client, ticket, await commands.changeSetting(change));
  } catch (error) {
    endChange(client, ticket, undefined);
    showErrorToast(toAppError(error));
    throw error;
  }
}

/**
 * Changes a setting. The screen shows the new value at once; if saving fails, that value is taken
 * back, and only that one, and the person is told, with the error code. `mutateAsync` settles once it
 * is saved or has failed.
 *
 * `preview` shows a value without saving it, for a slider that is still being dragged. The next
 * `mutate` saves the final value, and a failure goes back to the value Rust has.
 *
 * It is no `useMutation`, which draws what uses it again as a save begins: a setting's own row would
 * show the new value a moment before the rest of the page has it, and a frame can fall between (#433).
 */
export function useChangeSetting() {
  const queryClient = useQueryClient();
  const [slider] = useState(() => ({}));

  return {
    mutate: (change: SettingChange) => {
      saveChange(queryClient, change, slider).catch(() => {});
    },
    mutateAsync: (change: SettingChange) => saveChange(queryClient, change, slider),
    preview: (change: SettingChange) => {
      previewChange(queryClient, slider, change);
    },
  };
}

/** Puts one setting back to its default. Rust knows the defaults; the screen follows its answer. */
export function useResetSetting() {
  return useSavedBy((key: SettingKey) => commands.resetSetting(key));
}

/**
 * A change Rust makes and answers with the settings after it, which the screen then follows. Its
 * answer does not undo what Rust announced while it was on its way.
 */
export function useSavedBy<Input>(save: (input: Input) => Promise<Settings>) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: save,
    onMutate: () => beginChange(queryClient),
    onSuccess: (saved, _input, ticket) => {
      endChange(queryClient, ticket, saved);
    },
    onError: (error, _input, ticket) => {
      if (ticket) endChange(queryClient, ticket, undefined);
      showErrorToast(toAppError(error));
    },
  });
}
