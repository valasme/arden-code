import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, launchApp, test } from "./fixtures";
import { pressKey, pressKeys, virtualKeys } from "./windows";

// These need the release build, where the browser features are turned off. Run them with
// `pnpm test:e2e:release`. In a debug build the browser keeps its shortcuts and menu on purpose.
test.skip(process.env["ARDEN_E2E_RELEASE"] !== "1", "needs a release build");

test.describe("the release build behaves like an app, not like a browser", () => {
  test("F5 does not reload the page, although Windows sends it to the web engine", async () => {
    const app = await launchApp();
    try {
      await expect(app.page.getByRole("main")).toBeVisible();
      await app.page.evaluate(() => {
        Reflect.set(window, "notReloaded", true);
      });

      // A key press through the debugging port never reaches the web engine's shortcuts, so this
      // one is a real key press on the keyboard.
      expect(pressKey(app.pid, virtualKeys.f5), "the app's window was not in front").toBe(true);
      await app.page.waitForTimeout(2500);

      expect(await app.page.evaluate(() => Reflect.get(window, "notReloaded"))).toBe(true);
    } finally {
      app.kill();
    }
  });

  test("the browser's keys reach the page, which acts on them and the browser does not (#307)", async () => {
    const app = await launchApp();
    try {
      await expect(app.page.getByRole("main")).toBeVisible();
      await app.page.evaluate(() => {
        const seen: string[] = [];
        Reflect.set(window, "keysSeen", seen);
        window.addEventListener("keydown", (event) => {
          if (event.key !== "Control" && event.key !== "Shift") seen.push(event.key.toLowerCase());
        });
      });
      const { control, shift, f, i, p, u, f12 } = virtualKeys;

      // Real key presses, through Windows: a press through the debugging port never reaches the
      // web engine's own shortcuts.
      for (const keys of [[control, p], [control, f], [control, u], [control, shift, i], [f12]]) {
        expect(pressKeys(app.pid, keys), "the app's window was not in front").toBe(true);
        // oxlint-disable-next-line no-await-in-loop -- the keys are pressed one after the other
        await app.page.waitForTimeout(300);
      }
      await app.page.waitForTimeout(1500);

      // The positive control: each key got to the page, so it also got to the web engine ...
      expect(await app.page.evaluate(() => Reflect.get(window, "keysSeen"))).toEqual([
        "p",
        "f",
        "u",
        "i",
        "f12",
      ]);
      // ... which opened nothing (print preview, a find bar, the source, the developer tools)
      // that took the focus from the page.
      expect(await app.page.evaluate(() => document.hasFocus())).toBe(true);
      await expect(app.page.getByRole("main")).toBeVisible();
    } finally {
      app.kill();
    }
  });

  test("a browser key bound to a command runs the command (#307)", async () => {
    const app = await launchApp();
    try {
      await expect(app.page.getByRole("main")).toBeVisible();
      const file = path.join(app.dataDir, "config", "settings.json");
      const settings = JSON.parse(readFileSync(file, "utf8"));
      settings.keyboard.shortcuts = { "palette.open": ["Ctrl+P"] };
      writeFileSync(file, JSON.stringify(settings));
      await app.page.waitForTimeout(1500);

      const { control, p } = virtualKeys;
      expect(pressKeys(app.pid, [control, p]), "the app's window was not in front").toBe(true);

      await expect(app.page.getByRole("dialog", { name: "Command palette" })).toBeVisible();
      expect(await app.page.evaluate(() => document.hasFocus())).toBe(true);
    } finally {
      app.kill();
    }
  });

  test("F12 opens the developer tools only in developer mode", async () => {
    const app = await launchApp();
    try {
      await expect(app.page.getByRole("main")).toBeVisible();
      const file = path.join(app.dataDir, "config", "settings.json");
      const setDeveloperMode = (on: boolean) => {
        const settings = JSON.parse(readFileSync(file, "utf8"));
        settings.advanced.developerMode = on;
        writeFileSync(file, JSON.stringify(settings));
      };

      // The web engine lists the developer tools among its pages while they are open. Whether
      // their window takes the focus is up to Windows, which can keep it from coming in front.
      const toolsOpen = async () => {
        const response = await fetch(`http://127.0.0.1:${app.debugPort}/json/list`);
        const targets: unknown = await response.json();
        if (!Array.isArray(targets)) return false;
        return targets.some((target: unknown) => {
          const url: unknown =
            typeof target === "object" && target !== null ? Reflect.get(target, "url") : undefined;
          return typeof url === "string" && url.startsWith("devtools://");
        });
      };

      // The positive control: in developer mode, F12 opens the tools, and again closes them.
      setDeveloperMode(true);
      await app.page.waitForTimeout(1500);
      expect(pressKeys(app.pid, [virtualKeys.f12]), "the app's window was not in front").toBe(true);
      await expect.poll(toolsOpen, { timeout: 10_000 }).toBe(true);
      expect(pressKeys(app.pid, [virtualKeys.f12]), "the app's window was not in front").toBe(true);
      await expect.poll(toolsOpen, { timeout: 10_000 }).toBe(false);

      setDeveloperMode(false);
      await app.page.waitForTimeout(1500);
      expect(pressKeys(app.pid, [virtualKeys.f12]), "the app's window was not in front").toBe(true);
      await app.page.waitForTimeout(2000);
      expect(await toolsOpen()).toBe(false);
      expect(await app.page.evaluate(() => document.hasFocus())).toBe(true);
    } finally {
      app.kill();
    }
  });

  test("the browser's own context menu is never left to open", async () => {
    const app = await launchApp();
    try {
      await expect(app.page.getByRole("main")).toBeVisible();
      await app.page.evaluate(() => {
        // This runs after the app's own handler, so it sees whether the menu was cancelled.
        window.addEventListener("contextmenu", (event) => {
          Reflect.set(window, "menuCancelled", event.defaultPrevented);
        });
      });

      await app.page.getByRole("main").click({ button: "right" });

      expect(await app.page.evaluate(() => Reflect.get(window, "menuCancelled"))).toBe(true);
    } finally {
      app.kill();
    }
  });

  test("developer mode gives the browser's shortcuts back, and turning it off takes them away", async () => {
    const app = await launchApp();
    try {
      await expect(app.page.getByRole("main")).toBeVisible();
      const file = path.join(app.dataDir, "config", "settings.json");
      const setDeveloperMode = (on: boolean) => {
        const settings = JSON.parse(readFileSync(file, "utf8"));
        settings.advanced.developerMode = on;
        writeFileSync(file, JSON.stringify(settings));
      };
      const markPage = () =>
        app.page.evaluate(() => {
          Reflect.set(window, "notReloaded", true);
        });
      const stillMarked = () =>
        app.page.evaluate(() => Reflect.get(window, "notReloaded") === true);

      setDeveloperMode(true);
      await app.page.waitForTimeout(1500);
      await markPage();
      expect(pressKey(app.pid, virtualKeys.f5), "the app's window was not in front").toBe(true);
      await app.page.waitForTimeout(2500);
      expect(await stillMarked(), "F5 reloads the page in developer mode").toBe(false);

      await expect(app.page.getByRole("main")).toBeVisible();
      setDeveloperMode(false);
      await app.page.waitForTimeout(1500);
      await markPage();
      expect(pressKey(app.pid, virtualKeys.f5), "the app's window was not in front").toBe(true);
      await app.page.waitForTimeout(2500);
      expect(await stillMarked(), "F5 does nothing once developer mode is off").toBe(true);
    } finally {
      app.kill();
    }
  });
});
