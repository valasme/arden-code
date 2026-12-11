import path from "node:path";

import { describe, expect, it } from "vitest";

import { Owned, startProcess } from "./owned";

describe("Starting a program for a test", () => {
  it("fails with the program's name when it cannot be started, and throws nothing later", async () => {
    const missing = path.join(import.meta.dirname, "no-such-program");

    await expect(startProcess(missing, [], { stdio: "ignore" })).rejects.toThrow(
      `could not start ${missing}`,
    );
  });

  it("gives the running process once it has started", async () => {
    const child = await startProcess(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], {
      stdio: "ignore",
    });
    try {
      expect(child.pid).toBeGreaterThan(0);
      expect(child.exitCode).toBeNull();
    } finally {
      child.kill();
    }
  });
});

describe("What a test owns", () => {
  it("is released newest first, every step even when one fails", () => {
    const released: string[] = [];
    const owned = new Owned();
    owned.add(() => released.push("folder"));
    owned.add(() => {
      throw new Error("the process was already gone");
    });
    owned.add(() => released.push("browser"));

    owned.release();

    expect(released).toEqual(["browser", "folder"]);
  });

  it("is released once, however often it is asked", () => {
    let released = 0;
    const owned = new Owned();
    owned.add(() => (released += 1));

    owned.release();
    owned.release();

    expect(released).toBe(1);
  });
});
