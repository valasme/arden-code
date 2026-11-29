import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { defaultStandIn, standInVariable } from "./standIn";

describe("The system settings that the app under test follows", () => {
  let folder = "";
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), "arden-standin-test-"));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it("are the normal text size and English (US), not those of the machine that runs the tests", () => {
    const env = defaultStandIn(folder);

    const file = env[standInVariable] ?? "";
    expect(file).not.toBe("");
    expect(existsSync(file)).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      textScalePercent: 100,
      locale: "en-US",
    });
  });

  it("are written into the folder given, which a test that names its own file does not touch", () => {
    const env = defaultStandIn(path.join(folder, "not-yet-there"));

    const file = env[standInVariable] ?? "";
    expect(file.startsWith(folder)).toBe(true);
    expect(existsSync(file)).toBe(true);
  });
});
