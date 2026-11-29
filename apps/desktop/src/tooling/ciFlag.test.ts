import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { normalizeCi } from "../../../../scripts/ci-flag";

// Wherever the tests are run from.
const wrapper = fileURLToPath(new URL("../../../../scripts/ci-flag.ts", import.meta.url));

describe("The CI variable that a shell sets", () => {
  it("is passed as true when it is 1, which is what the Tauri CLI accepts", () => {
    expect(normalizeCi({ CI: "1" })).toEqual({ CI: "true" });
  });

  it("is passed as false when it is 0", () => {
    expect(normalizeCi({ CI: "0" })).toEqual({ CI: "false" });
  });

  it("is left alone when it is already true or false, or not set", () => {
    expect(normalizeCi({ CI: "true" })).toEqual({ CI: "true" });
    expect(normalizeCi({ CI: "false" })).toEqual({ CI: "false" });
    expect(normalizeCi({ PATH: "x" })).toEqual({ PATH: "x" });
  });

  it("changes nothing else", () => {
    expect(normalizeCi({ CI: "1", PATH: "x" })).toEqual({ CI: "true", PATH: "x" });
  });

  it("reaches the program that the wrapper runs", () => {
    const run = spawnSync(process.execPath, [wrapper, "node", "-p", "process.env.CI"], {
      env: { ...process.env, CI: "1" },
      encoding: "utf8",
    });

    expect(run.stdout.trim()).toBe("true");
    expect(run.status).toBe(0);
  });

  it("ends with the exit code of the program that the wrapper runs", () => {
    const run = spawnSync(process.execPath, [wrapper, "node", "-p", "process.exit(3)"], {
      encoding: "utf8",
    });

    expect(run.status).toBe(3);
  });
});
