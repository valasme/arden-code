import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";

import { Owned, startProcess } from "../e2e/owned";
import { executable, pathWithoutAgents, runs, until } from "./fixtures";

/** The name the window gives itself, which on Wayland is its app ID, or nothing before it is there. */
function windowName(): string | undefined {
  try {
    const said = execFileSync("xprop", ["-name", "Arden Code", "WM_CLASS"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return /^WM_CLASS\(STRING\) = "([^"]+)"/.exec(said)?.[1];
  } catch {
    // xprop fails while no window has that title.
    return undefined;
  }
}

/**
 * Starts the app as a person's desktop does, with the folders of a new person, until its window is
 * there. `env` is given the folder that holds them.
 */
async function startForSomeoneNew(env: (home: string) => NodeJS.ProcessEnv = () => ({})) {
  const owned = new Owned();
  const home = mkdtempSync(path.join(tmpdir(), "arden-e2e-home-"));
  const { ARDEN_CODE_DATA_DIR: _, ...inherited } = process.env;
  const app = await startProcess(executable, [], {
    env: {
      ...inherited,
      PATH: pathWithoutAgents(),
      // xprop sees the windows of an X server only.
      GDK_BACKEND: "x11",
      XDG_CONFIG_HOME: path.join(home, "config"),
      XDG_DATA_HOME: path.join(home, "share"),
      ...env(home),
    },
    stdio: "ignore",
  });
  const close = async () => {
    try {
      app.kill();
      await until(() => app.pid === undefined || !runs(app.pid), "the app to end", 10_000);
    } finally {
      owned.release();
    }
  };
  owned.add(() => {
    rmSync(home, { recursive: true, force: true });
  });
  owned.add(() => app.kill("SIGKILL"));
  try {
    await until(() => windowName() !== undefined, "the window");
  } catch (error) {
    await close();
    throw error;
  }
  return { entries: path.join(home, "share", "applications"), close };
}

test.describe("the app's icon on Linux", () => {
  test("the window is named after a desktop entry the app brought, which has the icon", async () => {
    const { entries, close } = await startForSomeoneNew();
    try {
      // A Wayland desktop finds a window's icon in the entry with the window's name, and nowhere else.
      const entry = readFileSync(path.join(entries, `${windowName()}.desktop`), "utf8");

      expect(entry).toMatch(/^Name=Arden Code$/m);
      // The app menu shows what a package installed, not this.
      expect(entry).toMatch(/^NoDisplay=true$/m);
      const icon = /^Icon=(.+)$/m.exec(entry)?.[1] ?? "";
      expect(readFileSync(icon).subarray(1, 4).toString()).toBe("PNG");
    } finally {
      await close();
    }
  });

  test("with a folder of its own for its files, the app leaves the person's desktop entries alone", async () => {
    const { entries, close } = await startForSomeoneNew((home) => ({
      ARDEN_CODE_DATA_DIR: path.join(home, "own"),
    }));
    try {
      expect(existsSync(entries)).toBe(false);
    } finally {
      await close();
    }
  });
});
