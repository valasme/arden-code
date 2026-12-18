/** Where `pnpm brand:build` writes, and how `pnpm brand:check` compares a fresh build with it. */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/**
 * Folders the build owns whole: every file in them is one it writes, so a file it no longer
 * writes is found and reported (F-384).
 */
const ownedFolders = ["brand/assets", "apps/desktop/public/brand", "apps/desktop/src-tauri/icons"];

/** Files the build writes in folders it shares with hand-written ones, such as the installer's. */
const ownedFiles = [
  "apps/desktop/src-tauri/installer/header.bmp",
  "apps/desktop/src-tauri/installer/sidebar.bmp",
  "apps/desktop/src/components/brand/logo-shapes.gen.ts",
];

/** The build's files under `root`, as forward-slashed paths from it, sorted. */
export function outputFiles(root: string): string[] {
  const inFolder = (folder: string) => {
    const full = path.join(root, folder);
    if (!existsSync(full)) return [];
    return readdirSync(full, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)));
  };
  const single = ownedFiles.filter((file) => existsSync(path.join(root, file)));
  return [...ownedFolders.flatMap(inFolder), ...single]
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => statSync(path.join(root, file)).isFile())
    .toSorted((a, b) => a.localeCompare(b, "en"));
}

export interface Comparison {
  /** Written by the build, and not in the repository. */
  missing: string[];
  /** In a folder the build owns, and no longer written by it. */
  orphaned: string[];
  /** In both, with different bytes. */
  changed: string[];
}

/** What differs between a fresh build in `built` and the files in `repository`. */
export function compareOutputs(built: string, repository: string): Comparison {
  const expected = outputFiles(built);
  const actual = new Set(outputFiles(repository));
  const wanted = new Set(expected);
  return {
    missing: expected.filter((file) => !actual.has(file)),
    orphaned: [...actual].filter((file) => !wanted.has(file)),
    changed: expected.filter(
      (file) =>
        actual.has(file) &&
        !readFileSync(path.join(built, file)).equals(readFileSync(path.join(repository, file))),
    ),
  };
}
