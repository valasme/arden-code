import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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

/**
 * Changes a setting. The screen shows the new value at once; if saving fails, that value is taken
 * back, and only that one, and the person is told, with the error code.
 *
 * `preview` shows a value without saving it, for a slider that is still being dragged. The next
 * `mutate` saves the final value, and a failure goes back to the value Rust has.
 */
export function useChangeSetting() {
  const queryClient = useQueryClient();
  const [slider] = useState(() => ({}));

  const mutation = useMutation({
    mutationFn: (change: SettingChange) => commands.changeSetting(change),
    onMutate: async (change) => {
      await queryClient.cancelQueries({ queryKey: settingsQuery.queryKey });
      return beginChange(queryClient, change, slider);
    },
    onError: (error, _change, ticket) => {
      if (ticket) endChange(queryClient, ticket, undefined);
      showErrorToast(toAppError(error));
    },
    onSuccess: (saved, _change, ticket) => {
      endChange(queryClient, ticket, saved);
    },
  });

  return {
    mutate: mutation.mutate,
    mutateAsync: mutation.mutateAsync,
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
