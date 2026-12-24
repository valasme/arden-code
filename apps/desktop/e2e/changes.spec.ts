import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, launchApp, test } from "./fixtures";

/** Runs the person's own `git` in `folder`, as a test's setup. */
function git(folder: string, ...args: string[]) {
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.autocrlf=false",
      ...args,
    ],
    { cwd: folder, stdio: "ignore" },
  );
}

test.describe("Changes in the inspector (ADR 0070)", () => {
  test("shows and copies a trusted project's uncommitted changes", async ({
    clipboard: _clipboard,
  }) => {
    const folder = mkdtempSync(path.join(tmpdir(), "arden-e2e-changes-"));
    git(folder, "init", "-q", "-b", "main");
    writeFileSync(path.join(folder, "notes.txt"), "one\n\ntwo\n");
    git(folder, "add", "-A");
    git(folder, "commit", "-q", "-m", "first");
    writeFileSync(path.join(folder, "notes.txt"), "one\n\n  2\n");
    writeFileSync(path.join(folder, "todo.md"), "- ship it\n");

    const app = await launchApp({ env: { ARDEN_CODE_FOLDER_DIALOG_ANSWER: folder } });
    try {
      const { page } = app;
      await expect(page.getByRole("main")).toBeVisible();
      await page.keyboard.press("Control+O");
      await expect(page.getByRole("main", { name: "Session" })).toBeVisible();
      await page.keyboard.press("Control+J");

      const inspector = page.getByRole("complementary", { name: "Inspector" });
      await expect(inspector.getByText("Trust this project to see its changes.")).toBeVisible();
      await inspector.getByRole("button", { name: "Trust…" }).click();
      await page
        .getByRole("alertdialog", { name: `Trust “${path.basename(folder)}”?` })
        .getByRole("button", { name: "Trust folder" })
        .click();

      const list = inspector.getByRole("list", { name: "Changed files" });
      await expect(list.getByRole("button")).toHaveText([/notes\.txt\+1 −1/, /todo\.md\+1 −0/], {
        timeout: 30_000,
      });
      await list.getByRole("button", { name: "Changed notes.txt" }).click();
      const lines = inspector.getByRole("region", { name: "notes.txt" });
      const rows = lines.locator("[data-line]");
      await expect(rows).toHaveText([" one", " ", "Removed −two", "Added +  2"]);
      const spoken = await lines.ariaSnapshot();
      expect(spoken).toContain("Removed");
      expect(spoken).toContain("Added");

      const first = await rows.first().locator("[data-marker]").boundingBox();
      const last = await rows.last().boundingBox();
      if (!first || !last) throw new Error("Changed lines are not visible");
      await page.mouse.move(first.x + first.width + 1, first.y + first.height / 2);
      await page.mouse.down();
      await page.mouse.move(last.x + last.width / 2, last.y + last.height / 2, { steps: 5 });
      await page.mouse.up();
      await page.keyboard.press("Control+c");
      const message = page.getByRole("textbox", { name: "Message" });
      await message.click();
      await page.keyboard.press("Control+v");
      await expect(message).toHaveValue("one\n\ntwo\n  2");
    } finally {
      app.kill();
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });
});
