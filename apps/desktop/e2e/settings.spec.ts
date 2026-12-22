import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Page } from "@playwright/test";
import { z } from "zod";

import { expect, launchApp, test } from "./fixtures";

const settingsFile = z.object({
  $schema: z.string(),
  version: z.number(),
  appearance: z.object({
    theme: z.enum(["system", "light", "dark", "black"]),
    cornerRadius: z.enum(["none", "small", "default", "large"]),
  }),
});

const configFolder = (dataDir: string) => path.join(dataDir, "config");
const settingsPath = (dataDir: string) => path.join(configFolder(dataDir), "settings.json");

function readSettings(dataDir: string) {
  return settingsFile.parse(JSON.parse(readFileSync(settingsPath(dataDir), "utf8")));
}

function newDataDir() {
  return mkdtempSync(path.join(tmpdir(), "arden-e2e-settings-"));
}

function writeSettings(dataDir: string, text: string) {
  mkdirSync(configFolder(dataDir), { recursive: true });
  writeFileSync(settingsPath(dataDir), text);
}

const invalidCopies = (dataDir: string) =>
  existsSync(configFolder(dataDir))
    ? readdirSync(configFolder(dataDir)).filter((name) => name.startsWith("settings.invalid-"))
    : [];

async function openAppearance(page: Page) {
  await page.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("link", { name: "Appearance" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Appearance" })).toBeVisible();
}

/** The corner of the list Corner radius is in, as the window draws it. */
const corner = (page: Page) =>
  page
    .getByRole("list", { name: "Theme" })
    .evaluate((list) => getComputedStyle(list).borderTopLeftRadius);

const cornerRadius = (page: Page, name: string) =>
  page.getByRole("radiogroup", { name: "Corner radius" }).getByRole("radio", { name });

test.describe("settings in the real app", () => {
  test("creates the settings file and its schema on the first launch", async () => {
    const app = await launchApp();
    try {
      await expect(app.page.getByRole("main")).toBeVisible();

      // The defaults from the plan (section 6.3), written out here as an independent check.
      expect(JSON.parse(readFileSync(settingsPath(app.dataDir), "utf8"))).toEqual({
        $schema: "./settings.schema.json",
        version: 3,
        general: { onStartup: "restore", checkForUpdates: true, regionalFormat: "system" },
        appearance: {
          theme: "system",
          cornerRadius: "default",
          zoom: 100,
          followTextSize: true,
          codeFontSize: 13,
          codeLigatures: false,
          reduceMotion: "system",
          smoothScrolling: true,
          showStatusBar: true,
          transcriptView: "normal",
          rowDetail: "title",
        },
        layout: { sidebarWidth: 260, inspectorWidth: 320 },
        notifications: { desktop: true },
        agents: { showUsageLimits: true, allowBypassPermissions: false, keepAwake: "off" },
        keyboard: { shortcuts: {} },
        advanced: {
          developerMode: false,
          hardwareAcceleration: true,
          logLevel: "info",
        },
      });
      const schema = z
        .object({ type: z.literal("object") })
        .parse(
          JSON.parse(
            readFileSync(path.join(configFolder(app.dataDir), "settings.schema.json"), "utf8"),
          ),
        );
      expect(schema.type).toBe("object");
    } finally {
      app.kill();
    }
  });

  test("rounds the corners as chosen at once, and still does after a restart (#407)", async () => {
    const dataDir = newDataDir();
    try {
      const first = await launchApp({ dataDir });
      try {
        await openAppearance(first.page);

        await cornerRadius(first.page, "None").click();

        await expect.poll(() => corner(first.page)).toBe("0px");
        await expect.poll(() => readSettings(dataDir).appearance.cornerRadius).toBe("none");
        await first.close();
      } finally {
        first.kill();
      }

      const second = await launchApp({ dataDir });
      try {
        await openAppearance(second.page);
        await expect(cornerRadius(second.page, "None")).toBeChecked();
        expect(await corner(second.page)).toBe("0px");
      } finally {
        second.kill();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("applies the theme at once and still has it after a restart", async () => {
    const dataDir = newDataDir();
    try {
      const first = await launchApp({ dataDir });
      try {
        await openAppearance(first.page);

        await first.page.getByRole("radio", { name: "Black" }).click();

        await expect(first.page.locator("html")).toHaveClass(/black/);
        await expect.poll(() => readSettings(dataDir).appearance.theme).toBe("black");
        await first.close();
      } finally {
        first.kill();
      }

      const second = await launchApp({ dataDir });
      try {
        await expect(second.page.getByRole("main")).toBeVisible();
        // Black is a layer over Dark (#406).
        await expect(second.page.locator("html")).toHaveClass(/dark black/);
        await openAppearance(second.page);
        await expect(second.page.getByRole("radio", { name: "Black" })).toBeChecked();

        await second.page.getByRole("radio", { name: "Light" }).click();
        await expect(second.page.locator("html")).toHaveClass(/light/);
        await expect(second.page.locator("html")).not.toHaveClass(/dark|black/);
      } finally {
        second.kill();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("picks up a hand edit of the file while the app runs", async () => {
    const app = await launchApp();
    try {
      await openAppearance(app.page);
      const before = readFileSync(settingsPath(app.dataDir), "utf8");

      writeFileSync(
        settingsPath(app.dataDir),
        before.replace('"theme": "system"', '"theme": "dark"'),
      );

      await expect(app.page.locator("html")).toHaveClass(/dark/);
      await expect(app.page.getByRole("radio", { name: "Dark" })).toBeChecked();
    } finally {
      app.kill();
    }
  });

  test("falls back to the defaults with a quiet notice when the file is broken at startup", async () => {
    const dataDir = newDataDir();
    try {
      writeSettings(dataDir, '{ "appearance": { "theme": ');

      const app = await launchApp({ dataDir });
      try {
        await expect(app.page.getByText(/ARD-SET-002/)).toBeVisible();
        expect(invalidCopies(dataDir)).toHaveLength(1);
        // The broken text is kept, untouched, for the person to fix.
        const kept = invalidCopies(dataDir)[0] ?? "";
        expect(readFileSync(path.join(configFolder(dataDir), kept), "utf8")).toBe(
          '{ "appearance": { "theme": ',
        );
        expect(readSettings(dataDir).appearance.theme).toBe("system");
      } finally {
        app.kill();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("falls back the same way when the file breaks while the app runs", async () => {
    const app = await launchApp();
    try {
      await openAppearance(app.page);
      await app.page.getByRole("radio", { name: "Dark" }).click();
      await expect(app.page.locator("html")).toHaveClass(/dark/);
      // The page shows a change before Rust has saved it. Break the file only once the save is in,
      // or the save would land on top of the broken file and replace it.
      await expect.poll(() => readSettings(app.dataDir).appearance.theme).toBe("dark");

      writeFileSync(settingsPath(app.dataDir), '{"appearance":{"theme":"purple"}}');

      await expect(app.page.getByText(/ARD-SET-002/)).toBeVisible();
      await expect(
        app.page
          .getByRole("radiogroup", { name: "Theme" })
          .getByRole("radio", { name: "Same as the system" }),
      ).toBeChecked();
      expect(invalidCopies(app.dataDir)).toHaveLength(1);
    } finally {
      app.kill();
    }
  });
});
