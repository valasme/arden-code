import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, test } from "@playwright/test";

import { startProcess } from "../e2e/owned";
import { appProcesses, executable, launchApp, logText, type RunningApp, until } from "./fixtures";

interface SilentBus {
  address: string;
  /** How many connections it has taken so far. */
  asked: () => number;
  close: () => void;
}

/** A session bus that takes every connection and never answers. */
function silentBus(): Promise<SilentBus> {
  const folder = mkdtempSync(path.join(tmpdir(), "arden-e2e-bus-"));
  const socket = path.join(folder, "bus");
  let asked = 0;
  return new Promise((resolve, reject) => {
    const server = createServer((connection) => {
      asked += 1;
      connection.on("error", () => {});
    });
    server.once("error", reject);
    server.listen(socket, () => {
      resolve({
        address: `unix:path=${socket}`,
        asked: () => asked,
        close: () => {
          server.close();
          rmSync(folder, { recursive: true, force: true });
        },
      });
    });
  });
}

/** Waits until the app's page is there. */
async function pageOf(app: RunningApp) {
  await until(
    async () => (await app.session.find('[data-area="titlebar"]')) !== undefined,
    "the page",
  );
}

/** Starts the app without a driver, and waits until it ends: how it ended, and what it said. */
async function startThatEnds(
  env: NodeJS.ProcessEnv,
): Promise<{ code: number | null; said: string }> {
  const start = await startProcess(executable, [], { env, stdio: ["ignore", "ignore", "pipe"] });
  const chunks: string[] = [];
  start.stderr?.on("data", (chunk: Buffer) => chunks.push(chunk.toString()));
  try {
    await until(() => start.exitCode !== null, "the second launch to end", 25_000);
  } finally {
    start.kill("SIGKILL");
  }
  return { code: start.exitCode, said: chunks.join("") };
}

/** The one process of the app that uses `dataDir`. */
function processOf(dataDir: string): number {
  const [id, ...others] = appProcesses(dataDir);
  if (id === undefined || others.length > 0) {
    throw new Error(`expected one copy of the app, found ${1 + others.length}`);
  }
  return id;
}

test.describe("the start on Linux", () => {
  test("a session bus that never answers does not keep the window from opening", async () => {
    const bus = await silentBus();
    const started = Date.now();
    try {
      const app = await launchApp({ env: { DBUS_SESSION_BUS_ADDRESS: bus.address } });
      try {
        await pageOf(app);

        expect(Date.now() - started).toBeLessThan(15_000);
        expect(logText(app.dataDir)).toContain("D-Bus did not answer within 5 seconds");
      } finally {
        await app.close();
      }
    } finally {
      bus.close();
    }
  });

  test("a second launch says so and ends when the running copy does not answer", async () => {
    const app = await launchApp();
    try {
      await pageOf(app);
      const first = processOf(app.dataDir);

      process.kill(first, "SIGSTOP");
      const second = await startThatEnds(app.env).finally(() => process.kill(first, "SIGCONT"));

      expect(second.said).toContain(
        "Arden Code is already running, but it did not answer within 10 seconds",
      );
      expect(second.code).toBe(1);
      expect(processOf(app.dataDir)).toBe(first);
    } finally {
      await app.close();
    }
  });

  test("a start that finds a copy that is ending waits for it, and then opens", async () => {
    const ending = mkdtempSync(path.join(tmpdir(), "arden-e2e-ending-"));
    const copy = await startProcess(executable, [], {
      env: { ...process.env, ARDEN_CODE_DATA_DIR: ending },
      stdio: "ignore",
    });
    try {
      await until(() => logText(ending).includes("page load"), "the first copy's page");
      // Stopped, it holds what it has and answers nothing, as a copy does while it ends.
      copy.kill("SIGSTOP");
      const end = setTimeout(() => copy.kill("SIGKILL"), 2000);
      try {
        const app = await launchApp();
        try {
          await pageOf(app);
        } finally {
          await app.close();
        }
      } finally {
        clearTimeout(end);
      }
    } finally {
      copy.kill("SIGKILL");
      rmSync(ending, { recursive: true, force: true });
    }
  });

  test("a start that cannot hold the app's folders says so and ends, and opens no second app", async () => {
    // A copy that goes without D-Bus cannot be reached: only its hold on the folders shows it.
    const bus = await silentBus();
    try {
      const app = await launchApp({ env: { DBUS_SESSION_BUS_ADDRESS: bus.address } });
      try {
        await pageOf(app);
        const first = processOf(app.dataDir);

        const second = await startThatEnds({ ...process.env, ARDEN_CODE_DATA_DIR: app.dataDir });

        expect(second.said).toContain("Another copy of Arden Code is using its folders");
        expect(second.said).toContain(app.dataDir);
        expect(second.code).toBe(1);
        expect(processOf(app.dataDir)).toBe(first);
      } finally {
        await app.close();
      }
    } finally {
      bus.close();
    }
  });

  test("a start that can tell neither from D-Bus nor from the folders whether it is alone ends", async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), "arden-e2e-unlockable-"));
    const nowhere = path.join(dataDir, "no-bus");
    try {
      // A folder where the lock's file belongs cannot be locked.
      mkdirSync(path.join(dataDir, "local", "arden-code.lock"), { recursive: true });

      const start = await startThatEnds({
        ...process.env,
        ARDEN_CODE_DATA_DIR: dataDir,
        DBUS_SESSION_BUS_ADDRESS: `unix:path=${nowhere}`,
      });

      expect(start.said).toContain("Arden Code could not hold its folders");
      expect(start.code).toBe(1);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("a start that replaces one without D-Bus asks D-Bus again", async () => {
    const bus = await silentBus();
    try {
      const app = await launchApp({ env: { DBUS_SESSION_BUS_ADDRESS: bus.address } });
      const next = () => appProcesses(app.dataDir).filter((id) => id !== first);
      let first = 0;
      try {
        await pageOf(app);
        first = processOf(app.dataDir);
        const asked = bus.asked();

        // The page goes with the app, so nothing may come back.
        await app.session
          .run(`window.__TAURI_INTERNALS__.invoke("restart_app");`)
          .catch(() => undefined);

        await until(() => next().length > 0, "the next start");
        await until(() => bus.asked() > asked, "the next start to ask D-Bus");
        await until(
          () => logText(app.dataDir).split("Arden Code started").length > 2,
          "the next start's log",
        );
      } finally {
        for (const id of next()) process.kill(id, "SIGKILL");
        // The app this session drove is gone, and the driver may say so.
        await app.close().catch(() => undefined);
      }
    } finally {
      bus.close();
    }
  });
});
