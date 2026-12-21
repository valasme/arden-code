import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Locator, Page } from "@playwright/test";
import { z } from "zod";

import { expect, launchApp, openDevPage, test } from "./fixtures";

/** Starts a session, sends a message, and returns the session view. */
async function ask(page: Page, message: string) {
  await expect(page.getByRole("main")).toBeVisible();
  // On the welcome state, New session goes to its message box, and sending starts the session
  // (#210); in a session that has turns, it starts a new one.
  await page.keyboard.press("Control+N");
  const box = page.getByRole("textbox", { name: "Message" });
  await expect(box).toBeFocused();
  await box.fill(message);
  await box.press("Enter");
  return page.getByRole("main", { name: "Session" });
}

/** The reply is over when the last line of the Demo agent's text has arrived. */
async function untilTheReplyEnds(session: Locator) {
  await expect(session.getByText(/shows how an unusual link asks first/)).toBeVisible({
    timeout: 20_000,
  });
  await expect(session.getByText("The Demo agent is replying…")).toBeHidden();
}

test.describe("sessions in the real app", () => {
  test("the first launch makes the Playground folder and shows it, and the welcome state", async () => {
    const app = await launchApp();
    try {
      await expect(
        app.page.getByRole("heading", {
          level: 1,
          name: "What should the Demo agent work on?",
        }),
      ).toBeVisible();

      expect(existsSync(path.join(app.dataDir, "local", "playground"))).toBe(true);
      const sidebar = app.page.getByRole("complementary", { name: "Sidebar" });
      await expect(sidebar.getByRole("heading", { name: "Playground" })).toBeVisible();
      await expect(sidebar.getByText("No sessions yet.")).toBeVisible();
    } finally {
      app.kill();
    }
  });

  test("Ctrl+N starts a Demo agent session, and a message streams a reply from Rust", async () => {
    const app = await launchApp();
    try {
      const session = await ask(app.page, "Hello from the test");

      await expect(
        app.page.getByRole("heading", { level: 1, name: "Hello from the test" }),
      ).toBeVisible();
      await expect(session.getByText("Hello from the test", { exact: true })).toBeVisible();
      await expect(session.getByText(/^This is the Demo agent\./).first()).toBeVisible();
      // The whole reply arrives, in pieces, and the reply ends.
      await untilTheReplyEnds(session);
      // The session is named after the first message.
      await expect(app.page.getByRole("link", { name: "Hello from the test" })).toBeVisible();
      await expect(session.locator("time").first()).toHaveAttribute(
        "datetime",
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
      );
    } finally {
      app.kill();
    }
  });

  test("Shift+Enter adds a line, and Enter sends it all", async () => {
    const app = await launchApp();
    try {
      await expect(app.page.getByRole("main")).toBeVisible();
      await app.page.getByRole("button", { name: "New session" }).click();
      const box = app.page.getByRole("textbox", { name: "Message" });
      await expect(box).toBeFocused();

      await app.page.keyboard.type("first");
      await app.page.keyboard.press("Shift+Enter");
      await app.page.keyboard.type("second");

      await expect(box).toHaveValue("first\nsecond");
      await app.page.keyboard.press("Enter");
      const session = app.page.getByRole("main", { name: "Session" });
      await expect(session.getByText(/^first\nsecond$/).first()).toBeVisible();
    } finally {
      app.kill();
    }
  });
});

test.describe("sessions kept between starts in the real app", () => {
  test("a session and its reply are there after the app is closed and started again", async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), "arden-e2e-sessions-"));
    try {
      const first = await launchApp({ dataDir });
      try {
        await untilTheReplyEnds(await ask(first.page, "Keep this session"));
        expect(existsSync(path.join(dataDir, "local", "sessions.db"))).toBe(true);
      } finally {
        await first.close();
      }

      const second = await launchApp({ dataDir });
      try {
        const sidebar = second.page.getByRole("complementary", { name: "Sidebar" });
        await sidebar.getByRole("link", { name: "Keep this session" }).click();
        const session = second.page.getByRole("main", { name: "Session" });
        await expect(
          second.page.getByRole("heading", { level: 1, name: "Keep this session" }),
        ).toBeVisible();
        // The person's message comes first; the Demo agent's reply quotes it.
        await expect(session.getByText("Keep this session", { exact: true }).first()).toBeVisible();
        await expect(session.getByText(/shows how an unusual link asks first/)).toBeVisible();
      } finally {
        second.kill();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("the session open last time opens again at the next start, unless the person starts fresh", async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), "arden-e2e-restore-"));
    const onStartup = () =>
      z
        .object({ general: z.object({ onStartup: z.string() }) })
        .parse(JSON.parse(readFileSync(path.join(dataDir, "config", "settings.json"), "utf8")))
        .general.onStartup;
    try {
      const first = await launchApp({ dataDir });
      try {
        await untilTheReplyEnds(await ask(first.page, "Open me again"));
      } finally {
        await first.close();
      }

      const second = await launchApp({ dataDir });
      try {
        await expect(
          second.page.getByRole("heading", { level: 1, name: "Open me again" }),
        ).toBeVisible();
        await second.page.keyboard.press("Control+,");
        await second.page.getByRole("radio", { name: "Start fresh" }).click();
        await expect.poll(onStartup).toBe("fresh");
      } finally {
        await second.close();
      }

      const third = await launchApp({ dataDir });
      try {
        await expect(
          third.page.getByRole("heading", {
            level: 1,
            name: "What should the Demo agent work on?",
          }),
        ).toBeVisible();
        // The session is still there, only not opened.
        await expect(third.page.getByRole("link", { name: "Open me again" })).toBeVisible();
      } finally {
        third.kill();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("an archived session stays archived after a restart, and comes back from the archived sessions page", async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), "arden-e2e-archive-"));
    try {
      const first = await launchApp({ dataDir });
      try {
        await untilTheReplyEnds(await ask(first.page, "Put this away"));
        await first.page.getByRole("button", { name: "Session actions" }).click();
        await first.page.getByRole("menuitem", { name: /^Archive/ }).click();
        await expect(first.page.getByText("This session is archived.")).toBeVisible();
      } finally {
        await first.close();
      }

      const second = await launchApp({ dataDir });
      try {
        // An archived session is not opened again at start.
        await expect(
          second.page.getByRole("heading", {
            level: 1,
            name: "What should the Demo agent work on?",
          }),
        ).toBeVisible();
        const sidebar = second.page.getByRole("complementary", { name: "Sidebar" });
        await sidebar.getByRole("link", { name: /Archived/ }).click();
        await expect(second.page.getByRole("link", { name: "Put this away" })).toBeVisible();
        await second.page.getByRole("button", { name: "Unarchive" }).click();

        await expect(second.page.getByText("No archived sessions.")).toBeVisible();
        await expect(sidebar.getByRole("link", { name: "Put this away" })).toBeVisible();
      } finally {
        second.kill();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("Ctrl+Shift+N starts a linked session, and the links lead both ways, also after a restart", async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), "arden-e2e-link-"));
    try {
      const first = await launchApp({ dataDir });
      try {
        await untilTheReplyEnds(await ask(first.page, "The first part"));

        await first.page.keyboard.press("Control+Shift+N");

        const links = first.page.getByRole("navigation", { name: "Linked sessions" });
        await expect(links).toHaveText(/Linked from\s*The first part/u);
        await expect(first.page.getByRole("textbox", { name: "Message" })).toBeFocused();
        await first.page.getByRole("textbox", { name: "Message" }).fill("The second part");
        await first.page.getByRole("textbox", { name: "Message" }).press("Enter");
        await expect(
          first.page.getByRole("heading", { level: 1, name: "The second part" }),
        ).toBeVisible();
      } finally {
        await first.close();
      }

      const second = await launchApp({ dataDir });
      try {
        // The linked session was the last one open.
        const links = second.page.getByRole("navigation", { name: "Linked sessions" });
        await links.getByRole("link", { name: "The first part" }).click();

        await expect(
          second.page.getByRole("heading", { level: 1, name: "The first part" }),
        ).toBeVisible();
        await expect(links).toHaveText(/Linked to\s*The second part/u);
      } finally {
        second.kill();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

test.describe("rich replies in the real app", () => {
  test("shows thinking, tool calls, file changes and status markers as cards", async () => {
    const app = await launchApp();
    try {
      const session = await ask(app.page, "Show me everything");
      await untilTheReplyEnds(session);

      await expect(session.getByText("The agent started working")).toBeVisible();
      const thinking = session.locator("details[data-item=thinking]");
      await expect(thinking).toHaveCount(1);
      await expect(thinking).not.toHaveAttribute("open", "");
      await thinking.getByText("Thinking").click();
      await expect(thinking.getByText(/I will not do any real work/)).toBeVisible();

      await expect(session.getByText("read_file")).toBeVisible();
      // What the tool answered is folded under its line in the Normal view (ADR 0051).
      await expect(session.getByText("42 lines")).toBeHidden();
      await session.getByText("read_file").click();
      await expect(session.getByText("42 lines")).toBeVisible();
      await expect(session.getByText("run_command")).toBeVisible();
      await expect(session.getByText("Failed", { exact: true })).toBeVisible();

      const files = [
        ["Created", "notes/demo.md"],
        ["Changed", "src/main.ts"],
        ["Deleted", "old/notes.txt"],
      ] as const;
      await Promise.all(
        files.flatMap(([kind, file]) => [
          expect(session.getByText(kind, { exact: true })).toBeVisible(),
          expect(session.getByText(file, { exact: true })).toBeVisible(),
        ]),
      );
      // Each file change opens to the lines of its own edit, folded in the Normal view (ADR 0073).
      const edit = session.locator("details[data-item=fileChange]", { hasText: "src/main.ts" });
      const added = edit.locator("[data-line=added]", { hasText: "greet(name);" });
      await expect(added).toBeHidden();
      await edit.getByText("src/main.ts", { exact: true }).click();
      await expect(added).toBeVisible();
      await expect(edit.locator("[data-line=removed]")).toHaveText('Removed −greet("world");');
    } finally {
      app.kill();
    }
  });

  test("draws Markdown, highlights code and copies it with the button", async ({
    clipboard: _clipboard,
  }) => {
    const app = await launchApp();
    try {
      const session = await ask(app.page, "Show me code");
      await untilTheReplyEnds(session);

      const heading = session.getByRole("heading", { name: "What a reply can show" });
      await expect(heading).toBeVisible();
      // A reply's own headings sit below the turn's (F-173): its first is a level 4 heading, whatever
      // the agent wrote. Playwright's own `level` goes by the element, and leaves this out.
      await expect(heading).toHaveAttribute("aria-level", "4");
      await expect(session.getByRole("cell", { name: "A card with counts" })).toBeVisible();
      // A short block fits, so it is no scroll region and no stop on the Tab key (F-290).
      const code = session.locator('[data-streamdown="code-block-body"][data-language="ts"]');
      await expect(code).not.toHaveAttribute("role", "group");
      // The colors arrive when the grammar has loaded.
      await expect(code.locator("code span[style]").first()).toBeVisible();

      await session.getByRole("button", { name: "Copy code" }).click();

      await expect(session.getByRole("status").filter({ hasText: "Copied" })).toHaveCount(1);
      const copied = execFileSync("powershell", ["-NoProfile", "-Command", "Get-Clipboard -Raw"], {
        encoding: "utf8",
      });
      expect(copied).toContain("function greet(name: string): string {");
      expect(copied).toContain("return `Hello, ${name}!`;");
    } finally {
      app.kill();
    }
  });

  test("asks before opening a link that is not a web address, and leaves the window alone", async () => {
    const app = await launchApp();
    try {
      const session = await ask(app.page, "Show me links");
      await untilTheReplyEnds(session);
      const before = app.page.url();

      await session.getByRole("link", { name: "Write to the team" }).click();

      const dialog = app.page.getByRole("alertdialog", { name: "Open this link?" });
      await expect(dialog.getByText(/mailto:hello@example\.com/)).toBeVisible();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await expect(dialog).toBeHidden();
      expect(app.page.url()).toBe(before);
      // A web address shows where it goes. It is not clicked here: that would start a browser.
      await expect(session.getByRole("link", { name: "links" })).toHaveAttribute(
        "href",
        "https://github.com/valasme/arden-code",
      );
    } finally {
      app.kill();
    }
  });

  test("refuses to navigate the window away from the app itself", async () => {
    const app = await launchApp();
    try {
      await expect(app.page.getByRole("main")).toBeVisible();
      const before = app.page.url();

      await app.page.evaluate(() => {
        window.location.href = "https://example.com/";
      });
      await app.page.waitForTimeout(1500);

      expect(app.page.url()).toBe(before);
      await expect(app.page.getByRole("main")).toBeVisible();
    } finally {
      app.kill();
    }
  });

  test("a message about an error ends the reply with an error", async () => {
    const app = await launchApp();
    try {
      const session = await ask(app.page, "Show me an error");

      await expect(session.getByText("You asked for an error", { exact: false })).toBeVisible({
        timeout: 20_000,
      });
      await expect(session.getByText("The reply stopped.")).toBeVisible();
    } finally {
      app.kill();
    }
  });
});

test.describe("stopping a reply and long sessions in the real app", () => {
  test("Esc stops the reply, and the turn says it was stopped", async () => {
    const app = await launchApp();
    try {
      const session = await ask(app.page, "Show me everything");
      await expect(session.getByText("The agent started working")).toBeVisible();
      await expect(session.getByText("The Demo agent is replying…")).toBeVisible();

      await app.page.keyboard.press("Escape");

      await expect(session.getByText("You stopped the reply")).toBeVisible();
      await expect(session.getByText("The Demo agent is replying…")).toBeHidden();
      // Nothing more arrives after the stop.
      const length = (await session.textContent())?.length ?? 0;
      await app.page.waitForTimeout(1500);
      expect((await session.textContent())?.length).toBe(length);
      // And the next message can be sent.
      const box = app.page.getByRole("textbox", { name: "Message" });
      await box.fill("Again");
      await box.press("Enter");
      await expect(session.getByText("Again", { exact: true })).toBeVisible();
    } finally {
      app.kill();
    }
  });

  test("a session of 10,000 messages comes by page, draws only a screenful and scrolls smoothly", async () => {
    const app = await launchApp();
    try {
      await openDevPage(app, "/dev/errors");
      await app.page.getByRole("button", { name: "Make a session of 10,000 messages" }).click();
      const session = app.page.getByRole("main", { name: "Session" });

      await expect(session.getByText("Message number 10000", { exact: true })).toBeVisible({
        timeout: 30_000,
      });
      expect(await session.locator("article").count()).toBeLessThan(60);

      // Only the last page of turns is read (ADR 0101). At the top, the page before it is read,
      // and the turn that was at the top stays where it was on the screen.
      const height = await session.evaluate((element) => element.scrollHeight);
      await session.evaluate((element) => {
        element.scrollTop = 0;
      });
      await expect
        .poll(() => session.evaluate((element) => element.scrollHeight), { timeout: 10_000 })
        .toBeGreaterThan(height);
      await expect(session.getByText("Message number 9951", { exact: true })).toBeInViewport();
      await expect(app.page.getByRole("button", { name: "Jump to latest" })).toBeVisible();
      await session.evaluate((element) => {
        element.scrollTop -= element.clientHeight / 2;
      });
      await expect(session.getByText("Message number 9950", { exact: true })).toBeInViewport();
      expect(await session.locator("article").count()).toBeLessThan(60);

      // Scroll down through the session a frame at a time, and look at how long the frames took.
      const frames = await session.evaluate(async (element) => {
        const durations: number[] = [];
        const step = (element.scrollHeight - element.clientHeight - element.scrollTop) / 300;
        let last = performance.now();
        for (let index = 0; index < 300; index += 1) {
          // oxlint-disable-next-line no-await-in-loop -- each frame follows the one before
          await new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
              element.scrollTop += step;
              resolve();
            });
          });
          const now = performance.now();
          durations.push(now - last);
          last = now;
        }
        return durations;
      });
      const sorted = frames.toSorted((a, b) => a - b);
      const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
      // Sixty frames a second is 16.7 ms a frame. A shared machine gets more room; a version that
      // drew every turn it had read would take far longer than this for every frame.
      expect(p95, `95% of frames took at most ${p95.toFixed(1)} ms`).toBeLessThan(50);

      // Away from the end, wherever the scroll stopped, the button brings the view back to it.
      await session.evaluate((element) => {
        element.scrollTop = element.scrollHeight / 2;
      });
      await app.page.getByRole("button", { name: "Jump to latest" }).click();
      await expect(session.getByText("Message number 10000", { exact: true })).toBeInViewport();
      await expect(app.page.getByRole("button", { name: "Jump to latest" })).toBeHidden();
    } finally {
      app.kill();
    }
  });
});
