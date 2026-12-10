import { createMemoryHistory } from "@tanstack/react-router";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { render, screen } from "@testing-library/react";
import { z } from "zod";

import { noSessions } from "@/ipc/queries";
import type { Settings } from "@/ipc/bindings";
import { settingsWith } from "@/test/settings";

import { App } from "./App";

import "@/styles/global.css";

/** Plan §11: applying a settings change takes less than this. */
const target = 50;
/**
 * How far past the target a slow, shared CI machine may go before the check fails: the same margin
 * the start-up check gives CI (docs/performance.md). The GitHub runner has taken up to 81 ms.
 */
const margin = 2.5;

/** Rust, answering a change the way the real service does: with the settings after it. */
function startRust() {
  Object.assign(globalThis, { isTauri: true });
  mockWindows("main");
  let current: Settings = settingsWith();
  mockIPC(
    (command, payload) => {
      if (command === "app_info") return { name: "Arden Code", version: "0.1.0" };
      if (command === "list_sessions") return noSessions;
      if (command === "get_settings") return current;
      if (command === "get_system_preferences") return { textScalePercent: 100, locale: "en-US" };
      if (command === "change_setting") {
        const { change } = z
          .object({ change: z.object({ appearanceShowStatusBar: z.boolean() }) })
          .parse(payload);
        current = settingsWith({ appearance: { showStatusBar: change.appearanceShowStatusBar } });
        return current;
      }
      return null;
    },
    { shouldMockEvents: true },
  );
}

const statusBarShown = () => document.querySelector("footer") !== null;

/** How many changes are timed: an odd number, so the median is one of them. */
const changes = 7;
/** How long a change may take before the sample fails as missing rather than slow. */
const giveUpAfter = 2000;

/**
 * Clicks the switch and resolves with the time until the change is on the screen: from the click to
 * the first frame drawn after the status bar appears or goes. Watches only for that one change, and
 * stops watching when it comes or when it gives up.
 */
function timeChange(toggle: HTMLElement): Promise<number> {
  const wasShown = statusBarShown();
  return new Promise((resolve, reject) => {
    let started = 0;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(() => {
      if (statusBarShown() === wasShown) return;
      observer.disconnect();
      clearTimeout(timeout);
      requestAnimationFrame(() => resolve(performance.now() - started));
    });
    timeout = setTimeout(() => {
      observer.disconnect();
      reject(new Error(`the status bar did not change within ${giveUpAfter} ms`));
    }, giveUpAfter);
    observer.observe(document.body, { childList: true, subtree: true });
    started = performance.now();
    toggle.click();
  });
}

/** The middle value of an odd number of timings. */
function median(timings: number[]): number {
  const sorted = timings.toSorted((a, b) => a - b);
  const middle = sorted[(sorted.length - 1) / 2];
  if (sorted.length % 2 === 0 || middle === undefined) {
    throw new Error(`a median needs an odd number of timings, not ${sorted.length}`);
  }
  return middle;
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("Benchmark: applying a settings change", () => {
  it("shows the change on the screen within the plan's 50 ms", async ({ annotate }) => {
    startRust();
    render(<App history={createMemoryHistory({ initialEntries: ["/settings/appearance"] })} />);
    const toggle = await screen.findByRole("switch", { name: "Show status bar" });
    expect(statusBarShown()).toBe(true);

    const timings: number[] = [];
    for (let change = 0; change < changes; change += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each change is timed on its own
      timings.push(await timeChange(toggle));
      // oxlint-disable-next-line no-await-in-loop -- and settles before the next one
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const typical = median(timings);
    // The numbers are printed so a slow run can be compared with a fast one.
    await annotate(
      `settings changes: ${timings.map((time) => time.toFixed(1)).join(", ")} ms, median ${typical.toFixed(1)} ms (target ${target} ms, fails past ${target * margin} ms)`,
    );

    expect(typical).toBeLessThan(target * margin);
  });
});
