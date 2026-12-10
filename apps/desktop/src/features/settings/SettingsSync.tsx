import { useQueryClient } from "@tanstack/react-query";
import { isTauri } from "@tauri-apps/api/core";
import { useEffect } from "react";

import { commands, events } from "@/ipc/bindings";
import { showNoticeToast } from "@/lib/errorToasts";
import { useTauriListener } from "@/lib/useTauriListener";

import { beginChange, endChange, settingsHeard } from "./changes";

/**
 * Keeps the settings on screen in step with Rust: a change made anywhere (another part of the UI, or
 * a hand edit of the file) arrives as an event. Also shows the notice for a settings file that could
 * not be used. Draws nothing.
 */
export function SettingsSync() {
  const queryClient = useQueryClient();

  useTauriListener(async () => {
    const stopListening = await events.settingsChanged.listen(({ payload }) => {
      settingsHeard(queryClient, payload.settings);
      if (payload.notice) showNoticeToast(payload.notice);
    });
    // The page starts with the settings Rust handed over when it made the window. A change made
    // before this listened, or before the page was reloaded, sent no event it heard: read them again.
    const reading = beginChange(queryClient);
    commands.getSettings().then(
      (settings) => {
        endChange(queryClient, reading, settings);
      },
      () => {
        endChange(queryClient, reading, undefined);
      },
    );
    return stopListening;
  });

  // A problem found while starting was waiting for the UI to be ready.
  useEffect(() => {
    if (!isTauri()) return undefined;
    let active = true;
    commands
      .takeSettingsNotice()
      .then((notice) => {
        if (active && notice) showNoticeToast(notice);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  return null;
}
