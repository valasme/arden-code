// Runs a command with the CI variable in the form the Tauri CLI accepts: it rejects `CI=1`, and
// wants `true` or `false`. Some shells set `CI=1`.
//
//   node scripts/ci-flag.ts tauri build --debug
//
// Playwright reads the same variable, and `true` means to it what `1` did.

import { spawnSync } from "node:child_process";

/** The environment with `CI` as `true` or `false` where it was `1` or `0`; the rest as it was. */
export function normalizeCi(env: Record<string, string | undefined>) {
  const ci = env["CI"];
  if (ci === "1") return { ...env, CI: "true" };
  if (ci === "0") return { ...env, CI: "false" };
  return env;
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
