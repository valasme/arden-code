import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { compareOutputs, outputFiles } from "./outputs.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

/** A folder laid out like the repository, with the files given. */
async function tree(files: Record<string, string>) {
  const root = await mkdtemp(path.join(tmpdir(), "arden-brand-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await Promise.all(
    Object.entries(files).map(async ([file, text]) => {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), text);
    }),
  );
  return root;
}

const built = {
  "brand/assets/svg/mark.svg": "<svg/>",
  "apps/desktop/src-tauri/icons/icon.ico": "ico",
  "apps/desktop/src-tauri/installer/header.bmp": "bmp",
};

describe("Comparing the brand files with a fresh build (F-384)", () => {
  it("finds nothing when the repository has what the build writes", async () => {
    const result = compareOutputs(await tree(built), await tree(built));

    expect(result).toEqual({ missing: [], orphaned: [], changed: [] });
  });

  it("finds a file the build no longer writes, in a folder the build owns", async () => {
    const repository = await tree({ ...built, "apps/desktop/src-tauri/icons/old-logo.png": "x" });

    expect(compareOutputs(await tree(built), repository).orphaned).toEqual([
      "apps/desktop/src-tauri/icons/old-logo.png",
    ]);
  });

  it("finds a file missing and a file changed", async () => {
    const repository = await tree({
      "brand/assets/svg/mark.svg": "<svg>edited</svg>",
      "apps/desktop/src-tauri/installer/header.bmp": "bmp",
    });

    expect(compareOutputs(await tree(built), repository)).toEqual({
      missing: ["apps/desktop/src-tauri/icons/icon.ico"],
      orphaned: [],
      changed: ["brand/assets/svg/mark.svg"],
    });
  });

  it("leaves alone the hand-written files beside a generated one", async () => {
    const repository = await tree({ ...built, "apps/desktop/src-tauri/installer/hooks.nsh": "!" });

    expect(compareOutputs(await tree(built), repository).orphaned).toEqual([]);
  });
});

describe("pnpm brand:check (F-451)", () => {
  it("writes nothing in the repository, whatever it finds", async () => {
    const files = outputFiles(repoRoot);
    const written = async () =>
      Promise.all(files.map(async (file) => (await stat(path.join(repoRoot, file))).mtimeMs));
    const before = await written();

    const run = spawnSync(process.execPath, [path.join(repoRoot, "brand/src/check.ts")], {
      cwd: repoRoot,
      encoding: "utf8",
    });

    expect(run.stderr).not.toContain("Error:");
    expect(await written()).toEqual(before);
  });
});
