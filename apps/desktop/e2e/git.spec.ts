import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, launchApp, pathKey, test } from "./fixtures";

/** A folder with fake programs in it, so detection does not depend on this computer. */
function fakeBin(files: Record<string, string>) {
  const folder = mkdtempSync(path.join(tmpdir(), "arden-e2e-bin-"));
  for (const [name, content] of Object.entries(files))
    writeFileSync(path.join(folder, name), content);
  return folder;
}

/** The programs the app may find are these and Windows' own, and nothing else. */
const windowsPath = String.raw`C:\Windows\System32;C:\Windows`;

test.describe("Settings → Git in the real app (#227)", () => {
  test("shows Git and the host CLIs found after start, and looks again when asked", async () => {
    const bin = fakeBin({
      "git.cmd": "@echo off\r\necho git version 2.56.1.windows.1\r\n",
      // Installed, with an account whose sign-in no longer works.
      "gh.cmd": [
        "@echo off",
        `if "%1"=="auth" goto auth`,
        "echo gh version 2.106.0 (2026-11-25)",
        "exit /b 0",
        ":auth",
        `echo {"hosts":{"github.com":[{"state":"error","login":"ada-lovelace"}]}}`,
      ].join("\r\n"),
    });
    const app = await launchApp({ env: { [pathKey]: `${bin};${windowsPath}` } });
    try {
      await app.page.getByRole("link", { name: "Settings" }).click();
      await app.page.getByRole("link", { name: "Git", exact: true }).click();
      await expect(app.page.getByRole("heading", { level: 1, name: "Git" })).toBeVisible();

      const git = app.page.getByRole("region", { name: "Git", exact: true });
      await expect(git.getByText("2.56.1", { exact: true })).toBeVisible();
      await expect(git.getByText(path.join(bin, "git.cmd"))).toBeVisible();
      const gh = app.page.getByRole("region", { name: "GitHub CLI" });
      await expect(gh.getByText("Not signed in")).toBeVisible();
      await expect(gh.getByText("Open a terminal and run gh auth login.")).toBeVisible();
      const glab = app.page.getByRole("region", { name: "GitLab CLI" });
      await expect(glab.getByText("Not installed")).toBeVisible();

      // The person installs the GitLab CLI, and asks again.
      writeFileSync(path.join(bin, "glab.cmd"), "@echo off\r\necho glab 1.48.0 (a1b2c3d4)\r\n");
      await app.page.getByRole("button", { name: "Look again" }).click();

      await expect(glab.getByText("1.48.0", { exact: true })).toBeVisible();
      // What a host CLI says about its accounts is never written to a log.
      const logs = path.join(app.dataDir, "local", "logs", "agents");
      const statuses = readdirSync(logs).filter((name) => name.startsWith("gh-auth-status-"));
      expect(statuses.length).toBeGreaterThan(0);
      for (const name of statuses)
        expect(readFileSync(path.join(logs, name), "utf8")).not.toContain("ada-lovelace");
    } finally {
      app.kill();
      rmSync(bin, { recursive: true, force: true });
    }
  });
});
