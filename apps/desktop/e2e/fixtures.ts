import { type ChildProcess, execFileSync } from "node:child_process";
import { createServer } from "node:net";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { type Browser, type Page, chromium, expect, test as base } from "@playwright/test";

import { Owned, startProcess } from "./owned";
import { executable, repoRoot } from "./program";
import { defaultStandIn } from "./standIn";
import { closeMainWindow, endLaunch, endTree } from "./windows";

export { executable } from "./program";

/** The workspace's stand-in for Claude Code (ADR 0038), built with the app. */
const standIn =
  process.env["ARDEN_E2E_CLAUDE"] ?? path.join(repoRoot, "target", "debug", "claude-stand-in.exe");

/**
 * A folder that holds the stand-in as `claude.exe`, with its settings beside it, and the
 * environment that puts it first on the app's `PATH`. Windows spells the variable as it likes, so
 * the one already there is replaced.
 */
export function claudeOnPath(settings: Record<string, unknown> = {}) {
  const bin = mkdtempSync(path.join(tmpdir(), "arden-e2e-claude-"));
  copyFileSync(standIn, path.join(bin, "claude.exe"));
  writeFileSync(path.join(bin, "stand-in.json"), JSON.stringify(settings));
  return {
    env: { [pathKey]: `${bin};${pathWithoutAgents()}` },
    remove: () => {
      rmSync(bin, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}

/** A port nothing is using, so each launch has its own debugging endpoint. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

/** The name Windows gives this process's `PATH` variable, whatever the case of its letters. */
export const pathKey =
  Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";

/**
 * This process's `PATH` without the folders that hold the person's own Claude Code or Codex, so the
 * app under test never finds them: it would start them, and make Claude the agent of a new session.
 * A test that needs Claude puts the workspace's stand-in first (ADR 0038).
 */
export function pathWithoutAgents(): string {
  const agents = ["claude.exe", "claude.cmd", "claude", "codex.exe", "codex.cmd", "codex"];
  return (process.env[pathKey] ?? "")
    .split(path.delimiter)
    .filter((folder) => !agents.some((name) => existsSync(path.join(folder, name))))
    .join(path.delimiter);
}

/**
 * Runs the app with all of its files in a folder of its own, so tests never touch real data. The web
 * engine keeps its files in the app's `local` folder there, as on a real install.
 */
export function appEnvironment(dataDir: string, debugPort: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ARDEN_CODE_DATA_DIR: dataDir,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${debugPort}`,
    // The engine ignores that variable on some machines, so the app is told the port as well.
    ARDEN_CODE_DEBUG_PORT: String(debugPort),
    // The same regional format on every machine; a test that follows Windows names its own file.
    ...defaultStandIn(path.join(dataDir, "test-system")),
    [pathKey]: pathWithoutAgents(),
  };
  // It would move the engine's files out of the app's folder.
  delete env["WEBVIEW2_USER_DATA_FOLDER"];
  return env;
}

/** The last lines of the app's own log files, to show what it was doing when a launch failed. */
function logTail(dataDir: string): string {
  const folder = path.join(dataDir, "local", "logs");
  try {
    if (!existsSync(folder)) return "(the app wrote no log)";
    const lines = readdirSync(folder).flatMap((name) =>
      readFileSync(path.join(folder, name), "utf8").split("\n"),
    );
    return lines
      .filter((line) => line.trim() !== "")
      .slice(-25)
      .join("\n");
  } catch (error) {
    // What a failure says is best effort: it must never hide the failure itself.
    return `(could not read the log: ${error instanceof Error ? error.message : String(error)})`;
  }
}

/**
 * What the web engine was doing when the app did not open its debugging port: which processes of
 * this launch exist, the arguments they were given, and which ports they listen on.
 */
function describeWebView(profile: string): string {
  try {
    return execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `
        $elevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
        "running as an administrator: $elevated"
        $processes = @(Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe' OR Name = 'arden-code.exe'")
        foreach ($p in $processes) {
          $line = [string]$p.CommandLine
          if ($p.Name -eq 'arden-code.exe' -or $line -like '*${profile.replaceAll("'", "''")}*') {
            # The browser process holds the arguments that matter; the helpers only need a glimpse.
            $limit = if ($line -like '*--type=*') { 160 } else { 2000 }
            "$($p.ProcessId) $($p.Name) $($line.Substring(0, [Math]::Min($limit, $line.Length)))"
          }
        }
        "--- listening ports of those processes ---"
        $ids = $processes | ForEach-Object { $_.ProcessId }
        Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
          Where-Object { $ids -contains $_.OwningProcess } |
          ForEach-Object { "$($_.LocalAddress):$($_.LocalPort) pid $($_.OwningProcess)" }
        `,
      ],
      { encoding: "utf8", timeout: 20_000 },
    ).trim();
  } catch (error) {
    return `(could not look: ${error instanceof Error ? error.message : String(error)})`;
  }
}

/** Everything the app has written to its log files so far, as text. */
export function logText(dataDir: string): string {
  const folder = path.join(dataDir, "local", "logs");
  if (!existsSync(folder)) return "";
  return readdirSync(folder)
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => readFileSync(path.join(folder, name), "utf8"))
    .join("\n");
}

/** What the app printed, so a failure can say why the app did not start. */
function collectOutput(app: ChildProcess): () => string {
  const chunks: string[] = [];
  app.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk.toString()));
  app.stderr?.on("data", (chunk: Buffer) => chunks.push(chunk.toString()));
  return () => chunks.join("").trim();
}

/* oxlint-disable no-await-in-loop -- polling is sequential by nature */
async function waitForDebugEndpoint(app: ChildProcess, output: () => string, debugPort: number) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (app.exitCode !== null) {
      throw new Error(`Arden Code exited early with code ${app.exitCode}\n${output()}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${debugPort}/json/version`);
      if (response.ok) return;
    } catch {
      // The web engine is not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(
    `Arden Code did not open its debugging port within 30 seconds\n${output() || "(no output)"}`,
  );
}
/* oxlint-enable no-await-in-loop */

/* oxlint-disable no-await-in-loop -- polling is sequential by nature */
/** The app's page. The debugging port can answer a moment before the web engine has made the page. */
async function waitForPage(browser: Browser): Promise<Page | undefined> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const page = browser.contexts()[0]?.pages()[0];
    if (page) return page;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return undefined;
}
/* oxlint-enable no-await-in-loop */

/**
 * Waits for the web engine on this profile folder to end. It goes on for a moment after the app has
 * ended, with files in the app's folder open (ADR 0031), so a test that removes that folder, or
 * starts the app on it again, must wait for it too. Whatever is left after a few seconds is ended.
 */
function waitForWebView(profile: string) {
  const folder = profile.replaceAll("'", "''");
  const script = `
    $engine = { @(Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'" |
      Where-Object { $_.CommandLine -like '*${folder}*' }) }
    $deadline = (Get-Date).AddSeconds(5)
    while ((& $engine).Count -gt 0 -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 100 }
    foreach ($left in (& $engine)) {
      Stop-Process -Id $left.ProcessId -Force -ErrorAction SilentlyContinue
      Wait-Process -Id $left.ProcessId -Timeout 5 -ErrorAction SilentlyContinue
    }
  `;
  try {
    execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
      stdio: "ignore",
    });
  } catch {
    // PowerShell could not look. The test goes on, and finds out if the folder is still in use.
  }
}

export interface RunningApp {
  process: ChildProcess;
  pid: number;
  /** The folder holding all of the app's files: settings, logs and crash reports. */
  dataDir: string;
  /** The folder the web engine keeps its files in: the app's `local` folder, as on a real install. */
  webViewProfile: string;
  /** The port the web engine listens on for the Chrome DevTools Protocol. */
  debugPort: number;
  /** The app's web page, attached over the Chrome DevTools Protocol. */
  page: Page;
  /**
   * Closes the window the way the user would, and waits for the app to save and exit, and its web
   * engine to end. Fails when the app does not end by itself, after ending it all the same.
   */
  close(): Promise<void>;
  /** Ends the app, everything it started and every start of it that restarting made. Safe to call after `close`. */
  kill(): void;
}

export interface LaunchOptions {
  /** The folder for the app's files. Defaults to a new empty one. */
  dataDir?: string;
  /** More environment variables for the app, such as the file that stands in for Windows' settings. */
  env?: Record<string, string>;
  /** Arguments for the app, such as `--open <folder>`. */
  args?: string[];
}

/** What every launch still running owns, so a test that fails before it ends its launch leaves none behind. */
const launches = new Set<Owned>();

/** Ends every launch a test left running. */
function endLaunches() {
  for (const owned of launches) owned.release();
}

/** Starts the app and attaches to its web page. */
export async function launchApp({
  dataDir,
  env = {},
  args = [],
}: LaunchOptions = {}): Promise<RunningApp> {
  const owned = new Owned();
  launches.add(owned);
  owned.add(() => launches.delete(owned));
  const data = dataDir ?? mkdtempSync(path.join(tmpdir(), "arden-e2e-data-"));
  // Removing temporary folders is best effort: the web engine can hold files for a moment after it
  // is told to stop, and the system's temporary folder is cleaned up eventually.
  if (!dataDir) {
    owned.add(() => {
      rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });
  }
  const profile = path.join(data, "local");
  let debugPort = 0;

  try {
    debugPort = await freePort();
    const app = await startProcess(executable, args, {
      env: { ...appEnvironment(data, debugPort), ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const pid = app.pid ?? 0;
    // Ends the app, what it started again by restarting, and its web engine, which goes on for a
    // moment with files in the app's folder open (ADR 0031).
    owned.add(() => {
      if (app.exitCode === null && app.signalCode === null) endTree(pid);
      endLaunch({ pid, webViewProfile: profile });
      waitForWebView(profile);
    });
    const output = collectOutput(app);

    await waitForDebugEndpoint(app, output, debugPort);
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
    owned.add(() => browser.close().catch(() => {}));
    const page = await waitForPage(browser);
    if (!page) throw new Error("the app has no page to attach to");
    // The page is attached while still blank; the app navigates to its own address a moment later.
    // Tests must not start before that, or their own navigation would race the app's.
    await page.waitForURL(/^https?:\/\/tauri\.localhost\//);
    await page.waitForLoadState("load");

    return {
      process: app,
      pid,
      dataDir: data,
      webViewProfile: profile,
      debugPort,
      page,
      async close() {
        try {
          closeMainWindow(pid);
          const exited = await new Promise<boolean>((resolve) => {
            if (app.exitCode !== null) {
              resolve(true);
              return;
            }
            const timer = setTimeout(() => {
              resolve(false);
            }, 10_000);
            app.once("exit", () => {
              clearTimeout(timer);
              resolve(true);
            });
          });
          // Closing is part of what a test checks: an app that does not end when its window is
          // closed fails the test, after it is ended all the same.
          if (!exited) {
            throw new Error("Arden Code did not end within 10 seconds of its window being closed");
          }
          await browser.close().catch(() => {});
        } finally {
          owned.release();
        }
      },
      kill() {
        owned.release();
      },
    };
  } catch (error) {
    const tail = logTail(data);
    const webView = describeWebView(profile);
    owned.release();
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${message}\n--- the app's own log ---\n${tail}\n--- the web engine (port ${debugPort}) ---\n${webView}`,
      { cause: error },
    );
  }
}

/**
 * Opens one of the development pages, such as `/dev/errors`. A page that does not come up says
 * so within twenty seconds, with the end of the app's own log, and not only when the test's whole
 * time has gone.
 */
export async function openDevPage(app: RunningApp, route: string) {
  try {
    await app.page.goto(`http://tauri.localhost${route}`, {
      timeout: 20_000,
      waitUntil: "domcontentloaded",
    });
    await app.page.getByRole("main").waitFor({ timeout: 20_000 });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${message}
--- the app's own log ---
${logTail(app.dataDir)}
--- the web engine ---
${describeWebView(app.webViewProfile)}`,
      { cause: error },
    );
  }
}

/** Starts a session, sends a message, and returns the session view. */
export async function ask(page: Page, message: string) {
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

/** The text on the clipboard of the desktop session, or `undefined` when it holds no text. */
function clipboardText(): string | undefined {
  const text = execFileSync(
    "powershell",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$text = Get-Clipboard -Raw; if ($null -ne $text) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text)) }",
    ],
    { encoding: "utf8" },
  ).trim();
  return text === "" ? undefined : Buffer.from(text, "base64").toString("utf8");
}

/**
 * Puts text back on the clipboard, or empties it when there was none. Windows PowerShell's
 * `Set-Clipboard` takes no empty value, so this goes through .NET's clipboard, which its default
 * single-threaded apartment may use. What PowerShell says on failure is kept for the error. An
 * empty variable reaches PowerShell as no variable at all, so "none" is `IsNullOrEmpty`: `-eq ''`
 * missed it, and `SetText` refused the empty text.
 */
function restoreClipboard(text: string | undefined) {
  execFileSync(
    "powershell",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Add-Type -AssemblyName System.Windows.Forms; if ([string]::IsNullOrEmpty($env:ARDEN_CLIPBOARD)) { [Windows.Forms.Clipboard]::Clear() } else { [Windows.Forms.Clipboard]::SetText([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:ARDEN_CLIPBOARD))) }",
    ],
    {
      env: { ...process.env, ARDEN_CLIPBOARD: Buffer.from(text ?? "", "utf8").toString("base64") },
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
}

export const test = base.extend<{
  appPage: Page;
  clipboard: void;
  launches: void;
  temporaryFolder: (prefix: string) => string;
}>({
  // Playwright requires fixtures to destructure their first argument, even when empty.
  // oxlint-disable-next-line no-empty-pattern
  appPage: async ({}, provide) => {
    const app = await launchApp();
    try {
      await provide(app.page);
    } finally {
      app.kill();
    }
  },
  /**
   * Every test ends what it launched, also when it fails before it does so itself: a launch left
   * running would take the next test's start for a second one, and hold its folders.
   */
  launches: [
    // It ends after the folders a test made are no longer in use: those are removed after it.
    async ({ temporaryFolder: _temporaryFolder }, provide) => {
      try {
        await provide();
      } finally {
        endLaunches();
      }
    },
    { auto: true },
  ],
  /**
   * Makes a new empty folder in the system's temporary folder, removed after the test whatever
   * happens, and after the app it was given to has ended.
   */
  // oxlint-disable-next-line no-empty-pattern
  temporaryFolder: async ({}, provide) => {
    const owned = new Owned();
    try {
      await provide((prefix) => {
        const folder = mkdtempSync(path.join(tmpdir(), prefix));
        owned.add(() => {
          rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
        });
        return folder;
      });
    } finally {
      owned.release();
    }
  },
  /**
   * For a test that uses the real clipboard of the desktop session: the text it held is put back
   * afterwards, whatever happens. What is not text, such as a picture, is not kept.
   */
  clipboard: [
    // oxlint-disable-next-line no-empty-pattern
    async ({}, provide) => {
      const before = clipboardText();
      try {
        await provide();
      } finally {
        restoreClipboard(before);
      }
    },
    { auto: false },
  ],
});

export { expect };
