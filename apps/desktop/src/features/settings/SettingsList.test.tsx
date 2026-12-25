import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { onTestFinished } from "vitest";
import { page } from "vitest/browser";
import { z } from "zod";

import { Toaster } from "@/components/Toaster";
import type { SettingKey, Settings, SystemPreferences } from "@/ipc/bindings";
import { defaultSettings } from "@/ipc/defaults.gen";
import { PLATFORM_GLOBAL } from "@/lib/platform";
import { animationsDone } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { settingsWith } from "@/test/settings";

import { SettingsList } from "./SettingsList";
import { SettingsSync } from "./SettingsSync";
import { SystemPreferencesSync } from "./SystemPreferencesSync";
import type { SettingsTab } from "./tabs";

import "@/styles/global.css";

/** Where each change lands in the settings, written out here so the test does not rely on the app. */
const places = {
  generalOnStartup: ["general", "onStartup"],
  generalCheckForUpdates: ["general", "checkForUpdates"],
  generalRegionalFormat: ["general", "regionalFormat"],
  appearanceTheme: ["appearance", "theme"],
  appearanceCornerRadius: ["appearance", "cornerRadius"],
  appearanceZoom: ["appearance", "zoom"],
  appearanceFollowTextSize: ["appearance", "followTextSize"],
  appearanceCodeFontSize: ["appearance", "codeFontSize"],
  appearanceCodeLigatures: ["appearance", "codeLigatures"],
  appearanceReduceMotion: ["appearance", "reduceMotion"],
  appearanceSmoothScrolling: ["appearance", "smoothScrolling"],
  appearanceShowStatusBar: ["appearance", "showStatusBar"],
  appearanceTranscriptView: ["appearance", "transcriptView"],
  appearanceRowDetail: ["appearance", "rowDetail"],
  layoutSidebarWidth: ["layout", "sidebarWidth"],
  layoutInspectorWidth: ["layout", "inspectorWidth"],
  notificationsDesktop: ["notifications", "desktop"],
  agentsShowUsageLimits: ["agents", "showUsageLimits"],
  agentsAllowBypassPermissions: ["agents", "allowBypassPermissions"],
  agentsKeepAwake: ["agents", "keepAwake"],
  advancedLogLevel: ["advanced", "logLevel"],
  advancedDeveloperMode: ["advanced", "developerMode"],
  advancedHardwareAcceleration: ["advanced", "hardwareAcceleration"],
} as const satisfies Record<SettingKey, readonly [keyof Settings, string]>;

const changeSchema = z.object({ change: z.record(z.string(), z.unknown()) });
const resetSchema = z.object({ key: z.string() });

/** A copy of the settings with one value replaced. */
function withValue(settings: Settings, key: SettingKey, value: unknown): Settings {
  const [group, name] = places[key];
  const copy = structuredClone(settings);
  Reflect.set(copy[group], name, value);
  return copy;
}

function valueOf(settings: Settings, key: SettingKey): unknown {
  const [group, name] = places[key];
  return Reflect.get(settings[group], name);
}

function isSettingKey(key: string): key is SettingKey {
  return key in places;
}

interface Options {
  settings?: Settings;
  /** What Windows says about the text size and the regional format. */
  system?: SystemPreferences;
  /** How long saving takes, so a test can look at the screen while it is still in progress. */
  savingTakes?: number;
  /** Makes saving fail the way Rust reports it: JSON text carrying the error. */
  failToSave?: boolean;
}

function startApp({
  settings = settingsWith(),
  system = { textScalePercent: 100, locale: "en-US", numberLocale: "en-US" },
  savingTakes = 0,
  failToSave = false,
}: Options = {}) {
  Object.assign(globalThis, { isTauri: true });
  let current = settings;
  const calls: { command: string; payload: unknown }[] = [];
  mockIPC(
    async (command, payload) => {
      calls.push({ command, payload });
      if (command === "get_settings") return current;
      if (command === "take_settings_notice") return null;
      if (command === "get_system_preferences") return system;
      if (command === "change_setting") {
        await new Promise((resolve) => setTimeout(resolve, savingTakes));
        if (failToSave) {
          throw JSON.stringify({
            code: "ARD-SET-001",
            messageKey: "errors.ARD-SET-001",
            details: "disk is full",
          });
        }
        const entry = Object.entries(changeSchema.parse(payload).change)[0];
        if (entry === undefined || !isSettingKey(entry[0])) throw new Error("unknown setting");
        current = withValue(current, entry[0], entry[1]);
        return current;
      }
      if (command === "reset_setting") {
        const { key } = resetSchema.parse(payload);
        if (!isSettingKey(key)) throw new Error(`unknown setting ${key}`);
        current = withValue(current, key, valueOf(defaultSettings, key));
        return current;
      }
      return null;
    },
    { shouldMockEvents: true },
  );
  return calls;
}

function renderTab(tab: SettingsTab) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SettingsSync />
      <SystemPreferencesSync />
      <SettingsList tab={tab} />
      <Toaster />
    </QueryClientProvider>,
  );
}

const savedChange = (calls: { command: string; payload: unknown }[]) =>
  calls.find((call) => call.command === "change_setting")?.payload;

/** Where an element ends on the screen, in whole pixels. */
const rightEdge = (element: HTMLElement) => Math.round(element.getBoundingClientRect().right);
const middle = (element: HTMLElement) => {
  const box = element.getBoundingClientRect();
  return box.top + box.height / 2;
};

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("General → On startup", () => {
  it("offers to restore the last session or start fresh, and restores by default", async () => {
    startApp();
    renderTab("general");

    await waitFor(() => {
      expect(screen.getByRole("radio", { name: "Restore the last session" })).toBeChecked();
    });
    expect(screen.getByRole("radio", { name: "Start fresh" })).not.toBeChecked();
    expect(screen.getByRole("radiogroup", { name: "On startup" })).toBeVisible();
  });

  it("saves the choice", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab("general");
    await screen.findByRole("radio", { name: "Start fresh" });

    await user.click(screen.getByRole("radio", { name: "Start fresh" }));

    await waitFor(() => {
      expect(savedChange(calls)).toEqual({ change: { generalOnStartup: "fresh" } });
    });
    expect(screen.getByRole("radio", { name: "Start fresh" })).toBeChecked();
  });
});

describe("General → Check for updates automatically", () => {
  it("is on by default, and saves a switch off", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab("general");
    const toggle = await screen.findByRole("switch", { name: "Check for updates automatically" });
    expect(toggle).toBeChecked();

    await user.click(toggle);

    await waitFor(() => {
      expect(savedChange(calls)).toEqual({ change: { generalCheckForUpdates: false } });
    });
    expect(toggle).not.toBeChecked();
  });
});

describe("General → Regional format", () => {
  it("follows Windows by default, and shows an example written that way", async () => {
    startApp({ system: { textScalePercent: 100, locale: "el-GR", numberLocale: "el-GR" } });
    renderTab("general");

    const group = await screen.findByRole("radiogroup", { name: "Regional format" });

    expect(within(group).getByRole("radio", { name: "Same as the system" })).toBeChecked();
    // A Greek regional format, although the text of the interface is English.
    expect(
      await screen.findByText("Example: 30/9/2026, 1.234.567,89, πριν από 5 λεπτά"),
    ).toBeVisible();
  });

  it("can be set to English (US), which changes the example at once and is saved", async () => {
    const calls = startApp({
      system: { textScalePercent: 100, locale: "el-GR", numberLocale: "el-GR" },
    });
    const user = userEvent.setup();
    renderTab("general");
    await screen.findByText(/^Example: 30\/9\/2026/);

    await user.click(screen.getByRole("radio", { name: "English (US)" }));

    expect(
      await screen.findByText("Example: 9/30/2026, 1,234,567.89, 5 minutes ago"),
    ).toBeVisible();
    await waitFor(() => {
      expect(savedChange(calls)).toEqual({ change: { generalRegionalFormat: "english" } });
    });
  });

  it("writes numbers in the system's number format when it differs from its date format (#343, F-267)", async () => {
    startApp({ system: { textScalePercent: 100, locale: "en-GB", numberLocale: "de-DE" } });
    renderTab("general");

    expect(
      await screen.findByText("Example: 30/09/2026, 1.234.567,89, 5 minutes ago"),
    ).toBeVisible();
  });

  it("follows a change of the Windows regional format while the app runs", async () => {
    startApp({ system: { textScalePercent: 100, locale: "de-DE", numberLocale: "de-DE" } });
    renderTab("general");
    await screen.findByText(/^Example: 30\.9\.2026/);

    await emit("system-preferences-changed", {
      preferences: { textScalePercent: 100, locale: "en-GB", numberLocale: "en-GB" },
    });

    expect(await screen.findByText(/^Example: 30\/09\/2026, 1,234,567\.89/)).toBeVisible();
  });
});

describe("Appearance → Follow the system text size", () => {
  it("is on by default, and saves a switch off", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab("appearance");
    const toggle = await screen.findByRole("switch", { name: "Follow the system text size" });
    expect(toggle).toBeChecked();

    await user.click(toggle);

    await waitFor(() => {
      expect(savedChange(calls)).toEqual({ change: { appearanceFollowTextSize: false } });
    });
    expect(toggle).not.toBeChecked();
  });
});

describe("Appearance → Theme", () => {
  it("offers the four themes, with the current one chosen", async () => {
    startApp({ settings: settingsWith({ appearance: { theme: "dark" } }) });
    renderTab("appearance");

    // The settings arrive from Rust a moment after the tab draws.
    await waitFor(() => {
      expect(screen.getByRole("radio", { name: "Dark" })).toBeChecked();
    });
    expect(screen.getByRole("radio", { name: "Light" })).not.toBeChecked();
    const group = screen.getByRole("radiogroup", { name: "Theme" });
    expect(within(group).getByRole("radio", { name: "Same as the system" })).not.toBeChecked();
    expect(within(group).getByRole("radio", { name: "Black" })).not.toBeChecked();
    expect(within(group).getAllByRole("radio")).toHaveLength(4);
  });

  it("saves Black when it is chosen (#406)", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab("appearance");

    await user.click(await screen.findByRole("radio", { name: "Black" }));

    await waitFor(() => {
      expect(savedChange(calls)).toEqual({ change: { appearanceTheme: "black" } });
    });
    expect(screen.getByRole("radio", { name: "Black" })).toBeChecked();
  });

  it("applies a choice at once, before the save has finished, and then saves it", async () => {
    const calls = startApp({ savingTakes: 400 });
    const user = userEvent.setup();
    renderTab("appearance");
    await screen.findByRole("radio", { name: "Dark" });

    await user.click(screen.getByRole("radio", { name: "Dark" }));

    // The save takes 400 ms, and the screen has not waited for it.
    expect(screen.getByRole("radio", { name: "Dark" })).toBeChecked();
    await waitFor(() => {
      expect(savedChange(calls)).toEqual({ change: { appearanceTheme: "dark" } });
    });
    expect(screen.getByRole("radio", { name: "Dark" })).toBeChecked();
  });

  it("puts the old choice back and shows the error code when saving fails", async () => {
    startApp({ settings: settingsWith({ appearance: { theme: "light" } }), failToSave: true });
    const user = userEvent.setup();
    renderTab("appearance");
    await screen.findByRole("radio", { name: "Light" });

    await user.click(screen.getByRole("radio", { name: "Dark" }));

    await waitFor(() => {
      expect(screen.getByRole("radio", { name: "Light" })).toBeChecked();
    });
    expect(await screen.findByText("Something went wrong (ARD-SET-001)")).toBeInTheDocument();
  });

  it("follows a change made somewhere else, such as a hand edit of the file", async () => {
    startApp({ settings: settingsWith({ appearance: { theme: "light" } }) });
    renderTab("appearance");
    await screen.findByRole("radio", { name: "Light" });

    await emit("settings-changed", {
      settings: settingsWith({ appearance: { theme: "dark" } }),
      notice: null,
    });

    await waitFor(() => {
      expect(screen.getByRole("radio", { name: "Dark" })).toBeChecked();
    });
  });
});

describe("Appearance → Corner radius (#407)", () => {
  it("offers None, Small, Default and Large, and saves the one chosen", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab("appearance");
    const group = await screen.findByRole("radiogroup", { name: "Corner radius" });
    const choices = within(group).getAllByRole("radio");
    expect(choices.map((choice) => choice.textContent)).toEqual([
      "None",
      "Small",
      "Default",
      "Large",
    ]);
    expect(within(group).getByRole("radio", { name: "Default" })).toBeChecked();

    await user.click(within(group).getByRole("radio", { name: "None" }));

    await waitFor(() => {
      expect(savedChange(calls)).toEqual({ change: { appearanceCornerRadius: "none" } });
    });
    expect(within(group).getByRole("radio", { name: "None" })).toBeChecked();
  });
});

describe("Appearance → Zoom and Code font size", () => {
  it("shows the zoom as a slider from 80 to 200 percent, read out with its unit", async () => {
    const user = userEvent.setup();
    startApp({ settings: settingsWith({ appearance: { zoom: 125 } }) });
    renderTab("appearance");

    const slider = await screen.findByRole("slider", { name: "Zoom" });

    await waitFor(() => {
      expect(slider).toHaveAttribute("aria-valuenow", "125");
    });
    expect(slider).toHaveAttribute("aria-valuetext", "125%");

    slider.focus();
    await user.keyboard("{Home}");
    expect(slider).toHaveAttribute("aria-valuetext", "80%");
    await user.keyboard("{End}");
    expect(slider).toHaveAttribute("aria-valuetext", "200%");
  });

  it("saves the zoom when a key moves the slider", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab("appearance");
    const slider = await screen.findByRole("slider", { name: "Zoom" });

    slider.focus();
    await user.keyboard("{ArrowRight}");

    await waitFor(() => {
      expect(savedChange(calls)).toEqual({ change: { appearanceZoom: 105 } });
    });
    expect(slider).toHaveAttribute("aria-valuenow", "105");
  });

  it("shows the code font size from 11 to 20 px and saves a new one", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab("appearance");
    const slider = await screen.findByRole("slider", { name: "Code font size" });
    expect(slider).toHaveAttribute("aria-valuetext", "13 px");

    slider.focus();
    await user.keyboard("{End}");
    expect(slider).toHaveAttribute("aria-valuetext", "20 px");
    await user.keyboard("{Home}");
    expect(slider).toHaveAttribute("aria-valuetext", "11 px");
    await user.keyboard("{ArrowRight}");

    await waitFor(() => {
      expect(calls.findLast((call) => call.command === "change_setting")?.payload).toEqual({
        change: { appearanceCodeFontSize: 12 },
      });
    });
  });

  it("shows a sample of code so the effect can be judged", async () => {
    startApp();
    renderTab("appearance");

    expect(await screen.findByText(/items\.filter/)).toBeVisible();
  });
});

describe("Appearance → Default transcript view (ADR 0051)", () => {
  it("is Normal by default, and saves Thinking or Verbose", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab("appearance");
    const group = await screen.findByRole("radiogroup", { name: "Default transcript view" });
    expect(within(group).getByRole("radio", { name: "Normal" })).toBeChecked();

    await user.click(within(group).getByRole("radio", { name: "Verbose" }));
    await user.click(within(group).getByRole("radio", { name: "Thinking" }));

    await waitFor(() => {
      expect(
        calls.filter((call) => call.command === "change_setting").map((call) => call.payload),
      ).toEqual([
        { change: { appearanceTranscriptView: "verbose" } },
        { change: { appearanceTranscriptView: "thinking" } },
      ]);
    });
  });
});

describe("Appearance → Row detail (#239)", () => {
  it("is Title only by default, and saves Status or Details", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab("appearance");
    const group = await screen.findByRole("radiogroup", { name: "Row detail" });
    expect(within(group).getByRole("radio", { name: "Title only" })).toBeChecked();

    await user.click(within(group).getByRole("radio", { name: "Details" }));
    await user.click(within(group).getByRole("radio", { name: "Status" }));

    await waitFor(() => {
      expect(
        calls.filter((call) => call.command === "change_setting").map((call) => call.payload),
      ).toEqual([
        { change: { appearanceRowDetail: "details" } },
        { change: { appearanceRowDetail: "status" } },
      ]);
    });
  });
});

describe("Appearance → the switches and Reduce motion", () => {
  it("has ligatures off and the status bar on by default, and saves each", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab("appearance");
    const ligatures = await screen.findByRole("switch", { name: "Code ligatures" });
    const statusBar = screen.getByRole("switch", { name: "Show status bar" });
    expect(ligatures).not.toBeChecked();
    expect(statusBar).toBeChecked();

    await user.click(ligatures);
    await user.click(statusBar);

    await waitFor(() => {
      expect(
        calls.filter((call) => call.command === "change_setting").map((call) => call.payload),
      ).toEqual([
        { change: { appearanceCodeLigatures: true } },
        { change: { appearanceShowStatusBar: false } },
      ]);
    });
  });

  it("follows Windows by default and can be set to on or off", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab("appearance");
    const group = await screen.findByRole("radiogroup", { name: "Reduce motion" });
    expect(group).toBeVisible();

    await user.click(screen.getByRole("radio", { name: "Reduce" }));
    await user.click(screen.getByRole("radio", { name: "Do not reduce" }));

    await waitFor(() => {
      expect(
        calls.filter((call) => call.command === "change_setting").map((call) => call.payload),
      ).toEqual([
        { change: { appearanceReduceMotion: "on" } },
        { change: { appearanceReduceMotion: "off" } },
      ]);
    });
  });
});

describe("Appearance → Smooth scrolling", () => {
  it("applies on Linux without a restart", async () => {
    vi.stubGlobal(PLATFORM_GLOBAL, "linux");
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const calls = startApp();
    const user = userEvent.setup();
    renderTab("appearance");
    await user.click(await screen.findByRole("switch", { name: "Smooth scrolling" }));
    await waitFor(() => {
      expect(savedChange(calls)).toEqual({ change: { appearanceSmoothScrolling: false } });
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByText("Restart Arden Code to apply this.")).toBeNull();
    expect(screen.getByText(/^Glide when scrolling/)).not.toHaveTextContent("restart");
  });

  it("is on by default, right after Reduce motion", async () => {
    startApp();
    renderTab("appearance");

    const smooth = await screen.findByRole("switch", { name: "Smooth scrolling" });
    expect(smooth).toBeChecked();
    const motion = screen.getByRole("radiogroup", { name: "Reduce motion" });
    const rows = screen.getAllByRole("listitem");
    const rowOf = (element: HTMLElement) => rows.findIndex((row) => row.contains(element));
    expect(rowOf(smooth)).toBe(rowOf(motion) + 1);
  });

  it("is saved when turned off, and asks to restart, since the web engine reads it when it starts", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab("appearance");

    await user.click(await screen.findByRole("switch", { name: "Smooth scrolling" }));

    const dialog = await screen.findByRole("alertdialog", { name: "Restart Arden Code?" });
    // The dialog fades in, and is not visible on its first frame: a busy machine can look then.
    await animationsDone(dialog);
    expect(
      within(dialog).getByText("Smooth scrolling changes the next time Arden Code starts."),
    ).toBeVisible();
    await waitFor(() => {
      expect(savedChange(calls)).toEqual({ change: { appearanceSmoothScrolling: false } });
    });
  });

  it("keeps its switch in line with the others, and the restart note along the foot of the row (#130)", async () => {
    // A window wide enough for each control to sit beside its setting's text, not under it.
    await page.viewport(1280, 800);
    onTestFinished(async () => {
      await page.viewport(414, 896);
    });
    startApp();
    const user = userEvent.setup();
    renderTab("appearance");

    const smooth = await screen.findByRole("switch", { name: "Smooth scrolling" });
    await user.click(smooth);
    await user.click(await screen.findByRole("button", { name: "Later" }));
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });

    const restart = await screen.findByRole("button", { name: "Restart now" });
    const note = screen.getByText("Restart Arden Code to apply this.");
    const label = screen.getByRole("heading", { name: "Smooth scrolling" });
    const description = screen.getByText(/^Glide when scrolling/);
    const statusBar = screen.getByRole("switch", { name: "Show status bar" });
    // The switch stays where every other switch is.
    expect(rightEdge(smooth)).toBe(rightEdge(statusBar));
    // The note is one line across the whole row, under its text and its switch: its words start
    // under the setting's name, and Restart now ends under the switch.
    expect(note.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      Math.max(description.getBoundingClientRect().bottom, smooth.getBoundingClientRect().bottom),
    );
    expect(note.getBoundingClientRect().left).toBeLessThan(label.getBoundingClientRect().left + 40);
    expect(rightEdge(restart)).toBeGreaterThanOrEqual(rightEdge(smooth) - 16);
    expect(Math.abs(middle(note) - middle(restart))).toBeLessThan(2);
  });
});

describe("Agents → Keep awake while agents work (#423)", () => {
  it("is Off by default, and saves Computer or Computer and screen", async () => {
    const calls = startApp();
    const user = userEvent.setup();
    renderTab("agents");
    const group = await screen.findByRole("radiogroup", { name: "Keep awake while agents work" });
    expect(within(group).getByRole("radio", { name: "Off" })).toBeChecked();

    await user.click(within(group).getByRole("radio", { name: "Computer" }));
    await user.click(within(group).getByRole("radio", { name: "Computer and screen" }));

    await waitFor(() => {
      expect(
        calls.filter((call) => call.command === "change_setting").map((call) => call.payload),
      ).toEqual([
        { change: { agentsKeepAwake: "computer" } },
        { change: { agentsKeepAwake: "computerAndScreen" } },
      ]);
    });
    expect(within(group).getByRole("radio", { name: "Computer and screen" })).toBeChecked();
  });

  it("says what it cannot prevent on battery", async () => {
    startApp();
    renderTab("agents");

    expect(
      await screen.findByRole("radiogroup", { name: "Keep awake while agents work" }),
    ).toHaveAccessibleDescription(/On battery, the computer may still go to sleep/);
  });
});

describe("Resetting a setting", () => {
  it("offers a reset only for a setting that is not at its default", async () => {
    startApp({ settings: settingsWith({ appearance: { zoom: 150 } }) });
    renderTab("appearance");

    expect(await screen.findByRole("button", { name: "Reset Zoom to its default" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Reset Theme to its default" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Reset Code font size/ })).toBeNull();
  });

  it("puts that setting back to its default, and only that one", async () => {
    const calls = startApp({
      settings: settingsWith({ appearance: { zoom: 150, theme: "dark" } }),
    });
    const user = userEvent.setup();
    renderTab("appearance");

    await user.click(await screen.findByRole("button", { name: "Reset Zoom to its default" }));

    await waitFor(() => {
      expect(screen.getByRole("slider", { name: "Zoom" })).toHaveAttribute("aria-valuenow", "100");
    });
    expect(calls.find((call) => call.command === "reset_setting")?.payload).toEqual({
      key: "appearanceZoom",
    });
    expect(screen.getByRole("radio", { name: "Dark" })).toBeChecked();
    expect(screen.queryByRole("button", { name: "Reset Zoom to its default" })).toBeNull();
    // The button that was pressed is gone, so focus goes to the setting instead of being lost.
    await waitFor(() => {
      expect(screen.getByRole("slider", { name: "Zoom" })).toHaveFocus();
    });
  });

  it("works for every kind of setting", async () => {
    startApp({
      settings: settingsWith({
        general: { onStartup: "fresh", checkForUpdates: false },
        appearance: { codeLigatures: true, showStatusBar: false, reduceMotion: "on" },
      }),
    });
    const user = userEvent.setup();
    const general = renderTab("general");

    await user.click(await screen.findByRole("button", { name: /Reset On startup/ }));
    await user.click(await screen.findByRole("button", { name: /Reset Check for updates/ }));

    await waitFor(() => {
      expect(screen.getByRole("radio", { name: "Restore the last session" })).toBeChecked();
    });
    await waitFor(() => {
      expect(screen.getByRole("switch", { name: /Check for updates/ })).toBeChecked();
    });
    general.unmount();
  });
});

describe("The settings tabs", () => {
  it.each(["general", "appearance"] as const)("%s has no accessibility violations", async (tab) => {
    startApp();
    const { container } = renderTab(tab);
    await screen.findAllByRole("heading", { level: 2 });

    await expectNoAccessibilityViolations(container);
  });

  it("has none while a setting can be reset either", async () => {
    startApp({ settings: settingsWith({ appearance: { zoom: 150, codeLigatures: true } }) });
    const { container } = renderTab("appearance");
    await screen.findByRole("button", { name: "Reset Zoom to its default" });

    await expectNoAccessibilityViolations(container);
  });
});

/** Each group's heading, with the settings in the list under it. */
const groups = () =>
  screen.getAllByRole("heading", { level: 2 }).map((heading) => [
    heading.textContent,
    within(screen.getByRole("list", { name: heading.textContent }))
      .getAllByRole("heading", { level: 3 })
      .map((setting) => setting.textContent),
  ]);

describe("Appearance in groups (#408)", () => {
  it("has every setting in a group of its kind, under the group's heading", async () => {
    startApp();
    renderTab("appearance");
    await screen.findByRole("switch", { name: "Show status bar" });

    expect(groups()).toEqual([
      ["Theme", ["Theme", "Corner radius"]],
      ["Text", ["Zoom", "Follow the system text size", "Code font size", "Code ligatures"]],
      ["Motion", ["Reduce motion", "Smooth scrolling"]],
      ["Window", ["Show status bar"]],
      ["Sessions", ["Default transcript view", "Row detail"]],
    ]);
  });

  it("shows the code preview with the settings for text", async () => {
    startApp();
    renderTab("appearance");
    const preview = (await screen.findByText("Code preview")).closest("figure");

    expect(preview?.previousElementSibling).toBe(screen.getByRole("heading", { name: "Text" }));
    expect(preview?.nextElementSibling).toBe(screen.getByRole("list", { name: "Text" }));
  });

  it("leaves a tab with one kind of setting as one list", async () => {
    startApp();
    renderTab("general");
    await screen.findByRole("switch", { name: /Check for updates/ });

    expect(screen.getAllByRole("list")).toEqual([screen.getByRole("list", { name: "General" })]);
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(3);
    expect(screen.queryByRole("heading", { level: 3 })).toBeNull();
  });
});

describe("The layout of a tab", () => {
  it("draws each setting as one row of a bordered list, its control at the end of the row", async () => {
    startApp();
    renderTab("appearance");
    const toggle = await screen.findByRole("switch", { name: "Show status bar" });
    const list = screen.getByRole("list", { name: "Window" });
    const row = toggle.closest("li");
    if (!row) throw new Error("the setting is not a row of the list");

    expect(getComputedStyle(list).borderTopWidth).toBe("1px");
    // The switch sits at the end of its row, beside the name rather than under it.
    const name = within(row).getByRole("heading", { name: "Show status bar" });
    expect(row.getBoundingClientRect().right - toggle.getBoundingClientRect().right).toBeLessThan(
      24,
    );
    expect(toggle.getBoundingClientRect().top).toBeLessThan(name.getBoundingClientRect().bottom);
  });

  it("moves nothing when a change makes a setting's reset button appear", async () => {
    startApp();
    const user = userEvent.setup();
    const { container } = renderTab("appearance");
    const ligatures = await screen.findByRole("switch", { name: "Code ligatures" });
    const layout = () =>
      [...container.querySelectorAll("h2, h3, p, [role=radio], [role=switch], [role=slider]")].map(
        (element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return { x, y, width, height };
        },
      );
    const before = layout();

    await user.click(ligatures);

    await screen.findByRole("button", { name: "Reset Code ligatures to its default" });
    expect(layout()).toEqual(before);
  });

  it("keeps the options of a choice the same size, whichever is chosen", async () => {
    startApp();
    const user = userEvent.setup();
    renderTab("appearance");
    const theme = await screen.findByRole("radiogroup", { name: "Theme" });
    const widths = () =>
      within(theme)
        .getAllByRole("radio")
        .map((option) => option.getBoundingClientRect().width);
    const before = widths();

    await user.click(within(theme).getByRole("radio", { name: "Dark" }));

    await waitFor(() => {
      expect(within(theme).getByRole("radio", { name: "Dark" })).toBeChecked();
    });
    expect(widths()).toEqual(before);
  });
});
