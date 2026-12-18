/**
 * `pnpm brand:check`: fails when the brand files in the repository differ from a fresh build. The
 * build is made in a temporary folder and compared there, so the check writes nothing (F-451); the
 * folders the build owns are compared whole, so a file it no longer writes is found too (F-384).
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildBrand } from "./build.ts";
import { compareOutputs } from "./outputs.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const built = mkdtempSync(path.join(tmpdir(), "arden-brand-check-"));

try {
  buildBrand(built);
  const { missing, orphaned, changed } = compareOutputs(built, repoRoot);
  const stale = [
    ...missing.map((file) => `  missing: ${file}`),
    ...changed.map((file) => `  changed: ${file}`),
    ...orphaned.map((file) => `  no longer built: ${file}`),
  ];
  if (stale.length > 0) {
    console.error("Brand outputs are out of date. Run `pnpm brand:build` and commit the result:");
    for (const line of stale) console.error(line);
    process.exitCode = 1;
  } else {
    console.log("Brand outputs are up to date.");
  }
} finally {
  rmSync(built, { recursive: true, force: true });
}
