import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef, useState } from "react";

import type { SettingChange } from "@/ipc/bindings";
import { useTauriListener } from "@/lib/useTauriListener";

import { useChangeSetting, useSettings } from "./useSettings";

/** How long a panel must stay the same width before that width is saved. */
const SAVE_AFTER = 400;

/** How long closing the window waits for Rust to save the widths still waiting. */
const CLOSING_SAVE = 1000;

/** Resolves after `milliseconds`. */
function after(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, milliseconds);
  });
}

/**
 * The widths the side panels had when the app started, and a way to remember new ones. A drag
 * reports every step, so a width is saved only once it has stopped changing. Closing the window
 * waits, for a second at most, until Rust has saved the widths still waiting (#326); a reload or a
 * page that goes away otherwise sends them without waiting for the answer.
 */
export function useRememberedLayout() {
  const { layout } = useSettings();
  const { mutate, mutateAsync } = useChangeSetting();
  const [startingWidths] = useState(layout);
  const saved = useRef(layout);
  useEffect(() => {
    saved.current = layout;
  });
  const waiting = useRef(new Map<string, { timer: number; change: SettingChange }>());

  /** The changes still waiting to be saved, which no longer wait. */
  const takeWaiting = () => {
    const pending = waiting.current;
    const changes = [...pending.values()].map(({ timer, change }) => {
      window.clearTimeout(timer);
      return change;
    });
    pending.clear();
    return changes;
  };

  // Answered or not, the window closes: a width is not worth keeping it open for.
  useTauriListener(async () =>
    getCurrentWindow().onCloseRequested(async () => {
      const saving = takeWaiting().map((change) => mutateAsync(change));
      if (saving.length === 0) return;
      await Promise.race([Promise.allSettled(saving), after(CLOSING_SAVE)]);
    }),
  );

  useEffect(() => {
    const pending = waiting.current;
    const saveNow = () => {
      for (const { timer, change } of pending.values()) {
        window.clearTimeout(timer);
        mutate(change);
      }
      pending.clear();
    };
    window.addEventListener("pagehide", saveNow);
    return () => {
      window.removeEventListener("pagehide", saveNow);
      saveNow();
    };
  }, [mutate]);

  const remember = (name: "sidebar" | "inspector", pixels: number) => {
    // A collapsed panel has no width to remember; it reopens at the last one.
    if (pixels <= 0) return;
    const width = Math.round(pixels);
    const current = name === "sidebar" ? saved.current.sidebarWidth : saved.current.inspectorWidth;
    const pending = waiting.current;
    window.clearTimeout(pending.get(name)?.timer);
    if (width === current) {
      pending.delete(name);
      return;
    }
    const change: SettingChange =
      name === "sidebar" ? { layoutSidebarWidth: width } : { layoutInspectorWidth: width };
    const timer = window.setTimeout(() => {
      pending.delete(name);
      mutate(change);
    }, SAVE_AFTER);
    pending.set(name, { timer, change });
  };

  return { startingWidths, remember };
}
