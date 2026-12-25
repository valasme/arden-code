import { existsSync } from "node:fs";
import path from "node:path";

import { expect, test } from "@playwright/test";

import {
  type ClaudeOnPath,
  claudeOnPath,
  launchApp,
  parentOf,
  processesOf,
  runs,
  until,
  type RunningApp,
} from "./fixtures";
import { sharpness, holdOnWholePixels, SHARP } from "./sharpness";
import { ENTER, type Element, type Point, type Session } from "./webdriver";

/** Whether the page shows this text anywhere. */
function shows(session: Session, text: string): Promise<boolean> {
  return session.run<boolean>("return document.body.innerText.includes(arguments[0]);", text);
}

/** The session view's transcript, which the welcome state does not have. */
/** The message box. */
const MESSAGE_BOX = 'textarea[aria-label="Message"]';

/** The button that opens the agent menu, labelled with the session's agent. */
const AGENT_BUTTON = 'button[aria-label^="Agent: "]';

/** Waits for an element, and returns it. */
async function element(session: Session, selector: string, what: string): Promise<Element> {
  let found: Element | undefined;
  await until(async () => {
    found = await session.find(selector);
    return found !== undefined;
  }, what);
  if (!found) throw new Error(`no ${what}`);
  return found;
}

/**
 * Goes to a new session with the sidebar's button: on the welcome state, its message box, which
 * starts the session when a message is sent (#210).
 */
async function newSession(session: Session) {
  await element(session, '[data-area="titlebar"]', "the page");
  const button = await session.pick(
    `return [...document.querySelectorAll("button, a")]
       .find((element) => element.textContent.trim().startsWith("New session")) ?? null;`,
  );
  expect(button, "a New session button").toBeDefined();
  await button?.click();
  await element(session, MESSAGE_BOX, "the new session's message box");
}

/** Writes a message in the open session's message box and sends it. */
async function say(session: Session, message: string) {
  const box = await element(session, MESSAGE_BOX, "the session's message box");
  await box.type(message);
  await box.type(ENTER);
}

/** The agent menu as the page has it: its button's label and focus, and its list's state. */
interface AgentMenuState {
  agent: string | null;
  focused: boolean;
  menu: "open" | "closing" | "none";
}

/**
 * Makes Claude the agent of the open session, as a person does with the agent menu: always through
 * the menu, also when the session has Claude already, so every run tests it. It returns only once
 * the menu has closed and given the focus back to its button: keys typed before then go to the
 * button, where a space opens the menu again. The welcome state can also change its agent by itself,
 * when Rust says what a new session starts with, and the button moves under a click; so each step
 * looks at the page again.
 */
async function chooseClaude(session: Session) {
  await element(session, AGENT_BUTTON, "the agent menu");
  let opened = false;
  await until(async () => {
    const state = await session.run<AgentMenuState>(
      `const button = document.querySelector(arguments[0]);
       const menu = document.querySelector('[role="menu"]');
       return {
         agent: button?.getAttribute("aria-label") ?? null,
         focused: button !== null && document.activeElement === button,
         menu: menu === null ? "none" : menu.hasAttribute("data-open") ? "open" : "closing",
       };`,
      AGENT_BUTTON,
    );
    if (state.menu === "open") {
      opened = true;
      const claude = await session.pick(
        `return [...document.querySelectorAll('[role="menuitemradio"]')]
           .find((item) => item.textContent.trim().startsWith("Claude")) ?? null;`,
      );
      await claude?.click();
      return false;
    }
    if (state.menu === "closing") return false;
    if (opened && state.agent === "Agent: Claude") return state.focused;
    await (await session.find(AGENT_BUTTON))?.click();
    return false;
  }, "Claude as the agent");
}

/**
 * Starts a Claude session through the stand-in, sends it a message and waits for the answer. When
 * a step fails, the failure says what the app showed and wrote, and what the stand-in read.
 */
async function claudeAnswers(app: RunningApp, claude: ClaudeOnPath, message: string) {
  const { session } = app;
  try {
    await newSession(session);
    await chooseClaude(session);
    await say(session, message);
    await until(() => shows(session, `You said: ${message}`), "Claude's answer", 30_000);
  } catch (error) {
    const running = processesOf(path.join(claude.bin, "claude")).filter((id) => runs(id));
    throw new Error(
      `${String(error)}\n${await app.report()}\n--- claude (running: ${running.join(", ") || "none"}) ---\n${claude.logText()}`,
      { cause: error },
    );
  }
}

test.describe("sessions on Linux", () => {
  test("the Demo agent streams a reply from Rust, and the files are in the app's folders", async () => {
    const app = await launchApp();
    try {
      await newSession(app.session);
      await say(app.session, "Hello from Linux");

      await until(() => shows(app.session, "This is the Demo agent."), "the Demo agent's reply");
      expect(existsSync(path.join(app.dataDir, "local", "playground"))).toBe(true);
      expect(existsSync(path.join(app.dataDir, "local", "sessions.db"))).toBe(true);
    } finally {
      await app.close();
    }
  });

  test("dragging across a file change selects the code without its marks", async () => {
    const app = await launchApp();
    const { session } = app;
    try {
      await newSession(session);
      await say(session, "Show me the changes");
      await until(() => shows(session, "old/notes.txt"), "the last file change");
      // The transcript can still scroll a summary out from under a click as the reply ends.
      // Open the file by name, then wait until the pointer can reach both ends of the edit.
      const lines = '[role="group"][aria-label="src/main.ts"]';
      await until(
        () =>
          session.run<boolean>(
            `const group = document.querySelector(arguments[0]);
             if (!group) return false;
             group.closest("details").open = true;
             group.scrollIntoView({ block: "center", behavior: "instant" });
             const rows = group.querySelectorAll("[data-line]");
             return [rows[0], rows[rows.length - 1]].every(row => {
               const box = row.getBoundingClientRect();
               return row.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
             });`,
            lines,
          ),
        "the file change to open",
      );

      // Start on the first character and finish just past the last, across both kinds of mark.
      const [start, end] = await session.run<[Point, Point]>(
        `const group = document.querySelector(arguments[0]);
         const rows = group.querySelectorAll("[data-line]");
         const bounds = row => {
           const range = document.createRange();
           range.selectNodeContents(row.lastChild);
           return range.getBoundingClientRect();
         };
         const first = bounds(rows[0]);
         const last = bounds(rows[rows.length - 1]);
         return [{ x: first.left + 1, y: first.top + first.height / 2 },
                 { x: last.right + 1, y: last.top + last.height / 2 }];`,
        lines,
      );
      await session.drag([start, end]);
      const selected = await session.run<string>("return getSelection().toString();");
      expect(selected).toBe(
        [
          'import { greet } from "./greet";',
          "",
          'greet("world");',
          'const name = process.argv[2] ?? "world";',
          "greet(name);",
          'console.log("Done.");',
        ].join("\n"),
      );
    } finally {
      await app.close();
    }
  });

  test("a Claude session answers through the claude found on PATH", async () => {
    const claude = claudeOnPath();
    const app = await launchApp({ path: claude.path });
    try {
      await claudeAnswers(app, claude, "Hello from the Linux test");

      expect(processesOf(path.join(claude.bin, "claude")).length).toBeGreaterThan(0);
    } finally {
      await app.close();
      claude.remove();
    }
  });
});

test.describe("agent programs end with the app on Linux", () => {
  for (const [signal, how] of [
    ["SIGTERM", "is told to stop"],
    ["SIGKILL", "is killed"],
  ] as const) {
    test(`Claude Code ends when the app ${how}`, async () => {
      const claude = claudeOnPath();
      const app = await launchApp({ path: claude.path });
      try {
        await claudeAnswers(app, claude, `Hello before ${signal}`);
        const [agent] = processesOf(path.join(claude.bin, "claude"));
        expect(agent, "the stand-in runs").toBeDefined();
        const appProcess = parentOf(agent ?? 0);

        process.kill(appProcess, signal);

        await until(() => !runs(agent ?? 0), "Claude Code to end", 10_000);
        await until(() => !runs(appProcess), "the app to end", 10_000);
      } finally {
        await app.close().catch(() => {});
        claude.remove();
      }
    });
  }
});

test("Jump to latest is sharp and leaves both sides of the transcript reachable", async () => {
  const app = await launchApp();
  const { session } = app;
  const jump = "main:has([role=feed]) + div";
  try {
    await newSession(session);
    await say(session, "Show me the changes. ".repeat(12));
    await until(() => shows(session, "old/notes.txt"), "the last file change");
    const blurred = [];
    /* oxlint-disable no-await-in-loop -- one window at a time */
    for (const [width, height] of [
      [1280, 640],
      [901, 601],
    ] as const) {
      await session.resize(width, height);
      for (const zoom of ["0.95", "1", "1.05", "1.1", "1.25"]) {
        await session.run(
          `document.querySelector(arguments[0]).removeAttribute("style");
          document.documentElement.style.setProperty("--zoom", arguments[1]);`,
          jump,
          zoom,
        );
        await until(
          () =>
            session.run<boolean>(
              `
          const jump = document.querySelector(arguments[0]);
          const view = jump.previousElementSibling;
          view.scrollTop = 0;
          const {left,right,top,height} = jump.querySelector("button").getBoundingClientRect();
          const box = view.getBoundingClientRect();
          return !jump.inert && getComputedStyle(jump).opacity === "1" && !jump.getAnimations().length &&
            Math.abs(left + right - box.left - box.right) <= 2 &&
            [left-5,right+5].every(x => view.contains(document.elementFromPoint(x,top+height/2)));`,
              jump,
            ),
          `Jump to latest centered and at rest at ${width} × ${height}, zoom ${zoom}`,
        );
        const pos = await session.run(
          "const el=document.querySelector(arguments[0]);return [el.getBoundingClientRect().left,el.getBoundingClientRect().width,getComputedStyle(el).translate,innerWidth]",
          jump,
        );
        const rest = await sharpness(session, jump);
        await holdOnWholePixels(session, jump);
        await session.runAsync(
          "const done=arguments[0];requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))",
        );
        const held = await sharpness(session, jump);
        const across = rest.across / held.across;
        console.log("SHARP", pos, zoom, across);
        if (!Number.isFinite(across) || across < SHARP || across > 1 / SHARP)
          blurred.push({ width, height, zoom, across });
      }
    }
    /* oxlint-enable no-await-in-loop */
    expect(blurred).toEqual([]);
  } finally {
    await app.close();
  }
});
