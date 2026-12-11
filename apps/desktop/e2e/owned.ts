import { type ChildProcess, type SpawnOptions, spawn } from "node:child_process";

/**
 * Starts a program and waits until it has started. A program that cannot be started fails here,
 * with its name, and not later as an `error` event that nothing listens for.
 */
export function startProcess(
  command: string,
  args: readonly string[],
  options: SpawnOptions,
): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, options);
    // Kept for the life of the process: an `error` event with no listener would end the test run.
    child.on("error", (error) => {
      reject(new Error(`could not start ${command}: ${error.message}`, { cause: error }));
    });
    child.once("spawn", () => {
      resolve(child);
    });
  });
}

/**
 * What a test has started or made, each with the step that ends or removes it, added as soon as it
 * exists. Released newest first, every step even when one fails: ending what a test owns is best
 * effort, and must never hide the test's own error or leave the rest behind.
 */
export class Owned {
  private steps: (() => unknown)[] = [];

  add(release: () => unknown) {
    this.steps.push(release);
  }

  release() {
    const steps = this.steps.toReversed();
    this.steps = [];
    for (const step of steps) {
      try {
        step();
      } catch {
        // Already gone, or the system cleans it up eventually.
      }
    }
  }
}
