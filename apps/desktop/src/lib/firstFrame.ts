import { isTauri } from "@tauri-apps/api/core";
import { z } from "zod";

import { fallbackSystemPreferences } from "@/features/settings/systemPreferences";
import { commands, type Settings, type SystemPreferences } from "@/ipc/bindings";
import { defaultSettings } from "@/ipc/defaults.gen";

import { cornerRadii } from "./appearance";
import { themeModes } from "./theme";

/**
 * Where Rust puts what the first frame needs, in a script that runs before the page's own code
 * (`first_frame_script` in `window.rs`). Both sides must use the same name; a contract test checks.
 */
export const FIRST_FRAME_GLOBAL = "__ARDEN_FIRST_FRAME__";

/** What the first frame is drawn with: the settings, and the system's text size and regional format. */
export interface FirstFrame {
  settings: Settings;
  systemPreferences: SystemPreferences;
}

/**
 * What the first frame reads of what was handed over: the appearance it is painted with, the parts
 * of the settings the app starts from, and the system's text size and regional format. Anything
 * else in the settings is Rust's to check; a handover without these cannot draw the first frame.
 */
const firstFrameShape = z.object({
  settings: z.object({
    general: z.object({}),
    appearance: z.object({
      theme: z.enum(themeModes),
      cornerRadius: z.enum(cornerRadii),
      zoom: z.number(),
      followTextSize: z.boolean(),
      codeFontSize: z.number(),
      codeLigatures: z.boolean(),
      reduceMotion: z.enum(["system", "on", "off"]),
    }),
    layout: z.object({}),
    notifications: z.object({}),
    agents: z.object({}),
    keyboard: z.object({}),
    advanced: z.object({}),
  }),
  systemPreferences: z.object({
    textScalePercent: z.number(),
    locale: z.string(),
    numberLocale: z.string(),
  }),
});

function isFirstFrame(value: unknown): value is FirstFrame {
  return firstFrameShape.safeParse(value).success;
}

/** How long the first frame waits for Rust before it is drawn with the defaults. */
const firstFrameDeadlineMs = 2000;

/**
 * What `reading` answers, or `fallback` when it fails or takes longer than `deadlineMs`: the first
 * frame never waits on Rust for long. The settings sync reads the settings again once the app is up.
 */
function withinDeadline<T>(reading: Promise<T>, fallback: () => T, deadlineMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      resolve(fallback());
    }, deadlineMs);
  });
  return Promise.race([reading.catch(fallback), late]).finally(() => {
    clearTimeout(timer);
  });
}

/** Takes what Rust handed over, once, so nothing reads it later when it may be out of date. */
function takeHandedOver(): FirstFrame | undefined {
  const handedOver: unknown = Reflect.get(globalThis, FIRST_FRAME_GLOBAL);
  Reflect.deleteProperty(globalThis, FIRST_FRAME_GLOBAL);
  return isFirstFrame(handedOver) ? handedOver : undefined;
}

function readSettings(deadlineMs: number): Promise<Settings> {
  if (!isTauri()) return Promise.resolve(defaultSettings);
  return withinDeadline(commands.getSettings(), () => defaultSettings, deadlineMs);
}

function readSystemPreferences(deadlineMs: number): Promise<SystemPreferences> {
  if (!isTauri()) return Promise.resolve(fallbackSystemPreferences());
  return withinDeadline(commands.getSystemPreferences(), fallbackSystemPreferences, deadlineMs);
}

/** Whether this page replaced one that was reloaded, such as after its web engine process stopped. */
function pageWasReloaded(): boolean {
  return performance
    .getEntriesByType("navigation")
    .some((entry) => entry instanceof PerformanceNavigationTiming && entry.type === "reload");
}

/**
 * The settings and system preferences for the first frame. Rust hands them to the page when it makes
 * the window, so the first frame does not wait for a round trip to Rust. They are from when the app
 * started, so a reloaded page asks for them instead, as does a page that was handed nothing, or
 * something the first frame cannot be drawn with, or a page in a browser. The defaults stand in
 * when there is no answer within `deadlineMs`.
 */
export async function readFirstFrame({
  reloaded = pageWasReloaded(),
  deadlineMs = firstFrameDeadlineMs,
} = {}): Promise<FirstFrame> {
  const handedOver = takeHandedOver();
  if (handedOver && !reloaded) return handedOver;
  const [settings, systemPreferences] = await Promise.all([
    readSettings(deadlineMs),
    readSystemPreferences(deadlineMs),
  ]);
  return { settings, systemPreferences };
}
