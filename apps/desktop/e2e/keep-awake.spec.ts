import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Page } from "@playwright/test";
import { z } from "zod";

import { ask, expect, launchApp, test } from "./fixtures";

/** A debug build writes what it holds awake to this file instead of asking Windows. */
const awakeFile = "ARDEN_CODE_KEEP_AWAKE_FILE";

async function openAgents(page: Page) {
  await page.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("link", { name: "Agents", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Agents" })).toBeVisible();
}

const keepAwake = (page: Page, name: string) =>
  page
    .getByRole("radiogroup", { name: "Keep awake while agents work" })
    .getByRole("radio", { name, exact: true });

const held = (file: string) =>
  existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];

/** The choice in the settings file, as Rust last saved it. */
function savedChoice(dataDir: string): string | undefined {
  const file = path.join(dataDir, "config", "settings.json");
  if (!existsSync(file)) return undefined;
  const saved = z
    .object({ agents: z.object({ keepAwake: z.string() }) })
    .safeParse(JSON.parse(readFileSync(file, "utf8")));
  return saved.success ? saved.data.agents.keepAwake : undefined;
}

test.describe("keeping the computer awake in the real app (#423)", () => {
  test("holds what the setting says from a message on, follows a change at once, and keeps the choice", async () => {
    const folder = mkdtempSync(path.join(tmpdir(), "arden-e2e-awake-"));
    const file = path.join(folder, "awake.txt");
    const dataDir = path.join(folder, "data");
    const first = await launchApp({ dataDir, env: { [awakeFile]: file } });
    try {
      await openAgents(first.page);
      await expect(keepAwake(first.page, "Off")).toBeChecked();
      await keepAwake(first.page, "Computer").click();
      await expect.poll(() => savedChoice(dataDir)).toBe("computer");
      expect(held(file), "no agent works yet").toEqual([]);

      await ask(first.page, "Work for a while");
      await expect.poll(() => held(file)).toEqual(["hold Computer"]);

      // It holds for half a minute after the reply too, so this is in time either way.
      await openAgents(first.page);
      await keepAwake(first.page, "Computer and screen").click();
      await expect
        .poll(() => held(file))
        .toEqual(["hold Computer", "hold ComputerAndScreen", "let go Computer"]);
      await keepAwake(first.page, "Off").click();
      await expect.poll(() => held(file).at(-1)).toBe("let go ComputerAndScreen");

      await keepAwake(first.page, "Computer and screen").click();
      await expect.poll(() => savedChoice(dataDir)).toBe("computerAndScreen");
      await first.close();

      const second = await launchApp({ dataDir, env: { [awakeFile]: file } });
      try {
        // The app opens the last session again, which would take the page away from Settings.
        await expect(
          second.page.getByRole("heading", { level: 1, name: "Work for a while" }),
        ).toBeVisible();
        await openAgents(second.page);
        await expect(keepAwake(second.page, "Computer and screen")).toBeChecked();
      } finally {
        second.kill();
      }
    } finally {
      first.kill();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
