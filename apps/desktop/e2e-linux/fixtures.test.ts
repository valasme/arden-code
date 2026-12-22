import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import { runs, until } from "./fixtures";

/** A program whose main thread ends at once while another of its threads goes on. */
const ENDING = `
import ctypes, threading, time
threading.Thread(target=time.sleep, args=(60,)).start()
SYS_exit = 60  # Ends the calling thread, not the process.
ctypes.CDLL(None).syscall(SYS_exit, 0)
`;

/** The state of a process, as Linux names it: `Z` once its main thread has ended. */
function stateOf(id: number): string | undefined {
  const stat = readFileSync(`/proc/${id}/stat`, "utf8");
  return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0];
}

describe.skipIf(process.platform !== "linux")("Whether a process runs", () => {
  let program: ChildProcess | undefined;
  afterEach(() => {
    program?.kill("SIGKILL");
  });

  it("does while one of its threads does, which holds everything the process held", async () => {
    program = spawn("python3", ["-c", ENDING], { stdio: "ignore" });
    const id = program.pid ?? 0;
    await until(() => stateOf(id) === "Z", "the main thread to end");

    expect(runs(id)).toBe(true);

    const ended = once(program, "exit");
    program.kill("SIGKILL");
    await ended;
    expect(runs(id)).toBe(false);
  });
});
