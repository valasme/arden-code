import { mockIPC } from "@tauri-apps/api/mocks";

import { defaultSettings } from "@/ipc/defaults.gen";
import type { Settings, SystemPreferences } from "@/ipc/bindings";

import { cornerRadii } from "./appearance";
import { FIRST_FRAME_GLOBAL, readFirstFrame } from "./firstFrame";
import { themeModes } from "./theme";

const darkSettings: Settings = {
  ...defaultSettings,
  appearance: { ...defaultSettings.appearance, theme: "dark" },
};
const greek: SystemPreferences = { textScalePercent: 150, locale: "el-GR", numberLocale: "el-GR" };

/** Runs the page as Tauri does, and records every command it sends to Rust. */
function runInTauri() {
  Object.assign(globalThis, { isTauri: true });
  const commands: string[] = [];
  mockIPC((command) => {
    commands.push(command);
    if (command === "get_settings") return darkSettings;
    if (command === "get_system_preferences") return greek;
    return null;
  });
  return commands;
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
  Reflect.deleteProperty(globalThis, FIRST_FRAME_GLOBAL);
});

describe("readFirstFrame", () => {
  it("uses what Rust handed to the page when it made the window, without asking Rust", async () => {
    const commands = runInTauri();
    Object.assign(globalThis, {
      [FIRST_FRAME_GLOBAL]: { settings: darkSettings, systemPreferences: greek },
    });

    await expect(readFirstFrame()).resolves.toEqual({
      settings: darkSettings,
      systemPreferences: greek,
    });
    expect(commands).toEqual([]);
  });

  it.each(themeModes)(
    "draws the first frame in the theme handed over, %s, without asking Rust (#406)",
    async (theme) => {
      const commands = runInTauri();
      const settings = {
        ...defaultSettings,
        appearance: { ...defaultSettings.appearance, theme },
      };
      Object.assign(globalThis, {
        [FIRST_FRAME_GLOBAL]: { settings, systemPreferences: greek },
      });

      await expect(readFirstFrame()).resolves.toEqual({ settings, systemPreferences: greek });
      expect(commands).toEqual([]);
    },
  );

  it.each(cornerRadii)(
    "draws the first frame with the corner radius handed over, %s, without asking Rust (#407)",
    async (cornerRadius) => {
      const commands = runInTauri();
      const settings = {
        ...defaultSettings,
        appearance: { ...defaultSettings.appearance, cornerRadius },
      };
      Object.assign(globalThis, {
        [FIRST_FRAME_GLOBAL]: { settings, systemPreferences: greek },
      });

      await expect(readFirstFrame()).resolves.toEqual({ settings, systemPreferences: greek });
      expect(commands).toEqual([]);
    },
  );

  it("asks Rust when the corner radius handed over is none it can draw", async () => {
    const commands = runInTauri();
    const appearance = { ...defaultSettings.appearance, cornerRadius: "round" };
    Object.assign(globalThis, {
      [FIRST_FRAME_GLOBAL]: {
        settings: { ...defaultSettings, appearance },
        systemPreferences: greek,
      },
    });

    await expect(readFirstFrame()).resolves.toEqual({
      settings: darkSettings,
      systemPreferences: greek,
    });
    expect(commands).toContain("get_settings");
  });

  it("takes what was handed over once, so nothing later reads it after it is out of date", async () => {
    runInTauri();
    Object.assign(globalThis, {
      [FIRST_FRAME_GLOBAL]: { settings: darkSettings, systemPreferences: greek },
    });

    await readFirstFrame();

    expect(FIRST_FRAME_GLOBAL in globalThis).toBe(false);
  });

  it("asks Rust after a reload, as what was handed over is from when the app started", async () => {
    const commands = runInTauri();
    Object.assign(globalThis, {
      [FIRST_FRAME_GLOBAL]: { settings: defaultSettings, systemPreferences: greek },
    });

    await expect(readFirstFrame({ reloaded: true })).resolves.toEqual({
      settings: darkSettings,
      systemPreferences: greek,
    });
    expect(commands.toSorted()).toEqual(["get_settings", "get_system_preferences"]);
    expect(FIRST_FRAME_GLOBAL in globalThis).toBe(false);
  });

  it("asks Rust when nothing was handed over", async () => {
    const commands = runInTauri();

    await expect(readFirstFrame()).resolves.toEqual({
      settings: darkSettings,
      systemPreferences: greek,
    });
    expect(commands.toSorted()).toEqual(["get_settings", "get_system_preferences"]);
  });

  it("starts with the defaults when Rust cannot answer", async () => {
    Object.assign(globalThis, { isTauri: true });
    mockIPC(() => {
      throw new Error("no answer");
    });

    const { settings, systemPreferences } = await readFirstFrame();

    expect(settings).toEqual(defaultSettings);
    expect(systemPreferences.textScalePercent).toBe(100);
  });

  it("starts with the defaults outside Tauri, such as in a browser", async () => {
    const { settings, systemPreferences } = await readFirstFrame();

    expect(settings).toEqual(defaultSettings);
    expect(systemPreferences.textScalePercent).toBe(100);
  });

  it("asks Rust when what was handed over cannot draw the first frame", async () => {
    const commands = runInTauri();
    Object.assign(globalThis, {
      [FIRST_FRAME_GLOBAL]: {
        settings: { ...darkSettings, appearance: { theme: "dark" } },
        systemPreferences: { locale: "el-GR" },
      },
    });

    await expect(readFirstFrame({ reloaded: false })).resolves.toEqual({
      settings: darkSettings,
      systemPreferences: greek,
    });
    expect(commands.toSorted()).toEqual(["get_settings", "get_system_preferences"]);
  });

  it("starts with the defaults when Rust takes too long to answer", async () => {
    Object.assign(globalThis, { isTauri: true });
    mockIPC(
      () =>
        new Promise(() => {
          // Rust never answers.
        }),
    );

    const { settings, systemPreferences } = await readFirstFrame({ deadlineMs: 50 });

    expect(settings).toEqual(defaultSettings);
    expect(systemPreferences.textScalePercent).toBe(100);
  });
});
