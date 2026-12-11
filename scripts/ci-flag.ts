// Runs a command with the CI variable in the form the Tauri CLI accepts: it rejects `CI=1`, and
// wants `true` or `false`. Some shells set `CI=1`.
//
//   node scripts/ci-flag.ts tauri build --debug
//
// The test configurations read the same variable through `isCi`.

import { spawnSync } from "node:child_process";

/** The environment with `CI` as `true` or `false` where it was `1` or `0`; the rest as it was. */
export function normalizeCi(env: Record<string, string | undefined>) {
  const ci = env["CI"];
  if (ci === "1") return { ...env, CI: "true" };
  if (ci === "0") return { ...env, CI: "false" };
  return env;
}

/**
 * Whether the tests run in CI. `0`, `false` and an empty value say they do not, as no `CI` does;
 * any other value, such as `1` or `true`, says they do.
 */
export function isCi(env: Record<string, string | undefined>): boolean {
  const ci = (env["CI"] ?? "").trim().toLowerCase();
  return ci !== "" && ci !== "0" && ci !== "false";
}

function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === undefined) {
    process.stderr.write("usage: node scripts/ci-flag.ts <command> [arguments]\n");
    process.exit(2);
  }
  // A shell finds the command in node_modules/.bin as pnpm's scripts do, and `.cmd` files on Windows.
  const run = spawnSync(command, args, {
    env: normalizeCi(process.env),
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (run.error) throw run.error;
  process.exit(run.status ?? 1);
}

if (import.meta.main) main();
