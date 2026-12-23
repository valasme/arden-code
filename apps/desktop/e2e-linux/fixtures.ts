import type { ChildProcess } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Owned, startProcess } from "../e2e/owned";
import { type Element, Session } from "./webdriver";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** The debug build from `pnpm build:debug`. Set ARDEN_E2E_EXE to test another build. */
export const executable =
  process.env["ARDEN_E2E_EXE"] ?? path.join(repoRoot, "target", "debug", "arden-code");

/** The workspace's stand-in for Claude Code (ADR 0038), built with the app. */
const standIn =
  process.env["ARDEN_E2E_CLAUDE"] ?? path.join(repoRoot, "target", "debug", "claude-stand-in");

/** Tauri's WebDriver server, which starts the app through WebKitGTK's own (`WebKitWebDriver`). */
const tauriDriver =
  process.env["ARDEN_E2E_TAURI_DRIVER"] ?? path.join(homedir(), ".cargo", "bin", "tauri-driver");

/** Holds a port the system picks, until `close`. */
function holdFreePort(): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        port: typeof address === "object" && address ? address.port : 0,
        close: () =>
          new Promise((closed) => {
            server.close(() => {
              closed();
            });
          }),
      });
    });
  });
}

/**
 * Two ports nothing is using, different from each other: the first is held until the second is
 * found. Freed in between, the system can give the same port twice: tauri-driver then takes it for
 * itself, WebKitWebDriver cannot listen on it, and tauri-driver passes every request on to itself.
 */
async function twoFreePorts(): Promise<[number, number]> {
  const first = await holdFreePort();
  try {
    const second = await holdFreePort();
    await second.close();
    return [first.port, second.port];
  } finally {
    await first.close();
  }
}

/**
 * This process's `PATH` without the folders that hold the person's own Claude Code or Codex, so the
 * app under test never finds them.
 */
export function pathWithoutAgents(): string {
  return (process.env["PATH"] ?? "")
    .split(path.delimiter)
    .filter((folder) => !["claude", "codex"].some((name) => existsSync(path.join(folder, name))))
    .join(path.delimiter);
}

export type ClaudeOnPath = ReturnType<typeof claudeOnPath>;

/**
 * A folder that holds the stand-in as `claude`, with its settings beside it. The stand-in writes how
 * it was started and every line it reads to its log, for the message of a failure.
 */
export function claudeOnPath(settings: Record<string, unknown> = {}) {
  const bin = mkdtempSync(path.join(tmpdir(), "arden-e2e-claude-"));
  const log = path.join(bin, "stand-in.log");
  copyFileSync(standIn, path.join(bin, "claude"));
  writeFileSync(path.join(bin, "stand-in.json"), JSON.stringify({ log, ...settings }));
  return {
    bin,
    path: `${bin}${path.delimiter}${pathWithoutAgents()}`,
    /** What the stand-in has written to its log so far. */
    logText: () => (existsSync(log) ? readFileSync(log, "utf8").trim() : "(no log)"),
    remove: () => {
      rmSync(bin, { recursive: true, force: true });
    },
  };
}

/** The ids of the processes whose program is `program`, read from `/proc`. */
export function processesOf(program: string): number[] {
  return readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .filter((id) => {
      try {
        return readFileSync(`/proc/${id}/cmdline`, "utf8").split("\0")[0] === program;
      } catch {
        return false;
      }
    })
    .map(Number);
}

/**
 * Whether a process runs: it exists and has not ended. One whose main thread has ended (a zombie
 * waits to be collected) runs for as long as another of its threads does: until the last one is
 * gone, the process holds its files and connections, such as the app's folders and its D-Bus name.
 */
export function runs(id: number): boolean {
  try {
    const stat = readFileSync(`/proc/${id}/stat`, "utf8");
    const state = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0];
    if (state !== "Z" && state !== "X") return true;
    return readdirSync(`/proc/${id}/task`).length > 1;
  } catch {
    return false;
  }
}

/** The id of the process that started `id`. */
export function parentOf(id: number): number {
  const stat = readFileSync(`/proc/${id}/stat`, "utf8");
  return Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
}

/**
 * The processes of the app started with `dataDir` as its folder. Only one copy of the app runs in a
 * desktop session: a copy that is still ending would take the next test's start for a second launch.
 */
export function appProcesses(dataDir: string): number[] {
  return processesOf(executable).filter((id) => {
    try {
      return readFileSync(`/proc/${id}/environ`, "utf8")
        .split("\0")
        .includes(`ARDEN_CODE_DATA_DIR=${dataDir}`);
    } catch {
      return false;
    }
  });
}

/**
 * Waits for the app started with `dataDir` to be gone, and kills what is left after a few seconds.
 * `known` are its processes found while it ran: one that is ending gives up its arguments and its
 * environment, by which `appProcesses` finds it, before its files and connections.
 */
async function waitForAppToEnd(dataDir: string, known: readonly number[]) {
  const found = new Set(known);
  const left = () => {
    for (const id of appProcesses(dataDir)) found.add(id);
    return [...found].filter((id) => runs(id));
  };
  try {
    await until(() => left().length === 0, "the app to end", 10_000);
  } catch {
    for (const id of left()) process.kill(id, "SIGKILL");
    await until(() => left().length === 0, "the app to be killed");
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

/* oxlint-disable no-await-in-loop -- polling is sequential by nature */
/**
 * Calls `check` until it holds, for at most `timeout` milliseconds. `check` is told how many are
 * left, for a request of its own to take no longer.
 */
export async function until(
  check: (remaining: number) => boolean | Promise<boolean>,
  what: string,
  timeout = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check(deadline - Date.now())) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Waits for the link to a page, and clicks it. */
export async function follow(session: Session, address: string) {
  let link: Element | undefined;
  await until(async () => {
    link = await session.find(`a[href$="${address}"]`);
    return link !== undefined;
  }, `the link to ${address}`);
  await link?.click();
}

async function waitForDriver(url: string, driver: ChildProcess, output: () => string) {
  await until(async (remaining) => {
    if (driver.exitCode !== null) {
      throw new Error(`tauri-driver exited with code ${driver.exitCode}\n${output()}`);
    }
    try {
      // A driver that takes the request and never answers would hold the wait past its time.
      const signal = AbortSignal.timeout(Math.max(1, Math.min(2000, remaining)));
      return (await fetch(`${url}/status`, { signal })).ok;
    } catch {
      return false;
    }
  }, "tauri-driver to listen");
}
/* oxlint-enable no-await-in-loop */

export interface RunningApp {
  session: Session;
  /** The environment the app was started with, for a second start that should reach it. */
  env: NodeJS.ProcessEnv;
  /** The folder holding all of the app's files. */
  dataDir: string;
  /**
   * What the page shows, where its focus is and what its text boxes hold, the app's log and
   * tauri-driver's output, for the message of a failure.
   */
  report(): Promise<string>;
  /** Ends the session, which closes the app, and the driver. */
  close(): Promise<void>;
}

export interface LaunchOptions {
  /** The folder for the app's files. Defaults to a new empty one. */
  dataDir?: string;
  /** The `PATH` the app is started with. Defaults to one with no agent CLI on it. */
  path?: string;
  /** More environment variables for the app. */
  env?: Record<string, string>;
}

/** Starts the app through tauri-driver, with all of its files in a folder of its own. */
export async function launchApp({
  dataDir,
  path: searchPath = pathWithoutAgents(),
  env = {},
}: LaunchOptions = {}): Promise<RunningApp> {
  const owned = new Owned();
  const data = dataDir ?? mkdtempSync(path.join(tmpdir(), "arden-e2e-data-"));
  if (!dataDir) {
    owned.add(() => {
      rmSync(data, { recursive: true, force: true });
    });
  }
  const appEnv = { ...process.env, ...env, ARDEN_CODE_DATA_DIR: data, PATH: searchPath };
  const chunks: string[] = [];
  const output = () => chunks.join("").trim();
  /** What tauri-driver and the app wrote, for the message of a failure. */
  const logs = () => {
    let log: string;
    try {
      log = logText(data);
    } catch (error) {
      // What a failure says is best effort: it must never hide the failure itself.
      log = `(could not read the log: ${String(error)})`;
    }
    return `--- tauri-driver ---\n${output()}\n--- app log ---\n${log}`;
  };
  try {
    const [port, nativePort] = await twoFreePorts();
    const driver = await startProcess(
      tauriDriver,
      ["--port", String(port), "--native-port", String(nativePort)],
      { env: appEnv, stdio: ["ignore", "pipe", "pipe"] },
    );
    owned.add(() => driver.kill());
    driver.stdout?.on("data", (chunk: Buffer) => chunks.push(chunk.toString()));
    driver.stderr?.on("data", (chunk: Buffer) => chunks.push(chunk.toString()));
    const url = `http://127.0.0.1:${port}`;
    await waitForDriver(url, driver, output);
    const session = await Session.start(url, {
      "tauri:options": { application: executable },
    });
    return {
      session,
      env: appEnv,
      dataDir: data,
      report: async () => {
        const page = await session
          .run<string>(
            `const focused = document.activeElement;
             const boxes = [...document.querySelectorAll("textarea")].map((box) => JSON.stringify(box.value));
             return [
               document.body.innerText,
               "--- focused ---",
               focused ? focused.outerHTML.slice(0, focused.outerHTML.indexOf(">") + 1) : "nothing",
               "--- text boxes ---",
               ...boxes,
             ].join("\\n");`,
          )
          .catch((error: unknown) => `(no page: ${String(error)})`);
        return `--- the page ---\n${page}\n${logs()}`;
      },
      close: async () => {
        const running = appProcesses(data);
        try {
          await session.end();
        } finally {
          try {
            await waitForAppToEnd(data, running);
          } finally {
            owned.release();
          }
        }
      },
    };
  } catch (error) {
    const message = `${String(error)}\n${logs()}`;
    try {
      await waitForAppToEnd(data, appProcesses(data));
    } finally {
      owned.release();
    }
    throw new Error(message, { cause: error });
  }
}
