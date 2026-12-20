import path from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** The debug build from `pnpm build:debug`. Set D7_E2E_EXE to test another build. */
export const executable = path.resolve(
  process.env["D7_E2E_EXE"] ?? path.join(repoRoot, "target", "debug", "arden-code.exe"),
);
