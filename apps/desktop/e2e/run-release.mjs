// Runs the tests that need the release build against target/release/arden-code.exe.
// Build it first with `pnpm build:release-tests`, the release build with its debugging endpoint,
// which the tests attach to; `pnpm test:e2e:release` does both.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "win32") {
  process.stderr.write(
    "The release tests run against the Windows release build only. On Linux, the end-to-end tests are `pnpm test:e2e:linux`.\n",
  );
  process.exit(1);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
// Arguments after the script, such as --repeat-each 10, go to Playwright.
const result = spawnSync(
  "pnpm",
  ["exec", "playwright", "test", "release.spec.ts", ...process.argv.slice(2)],
  {
    stdio: "inherit",
    shell: true,
    env: {
      ...process.env,
      ARDEN_E2E_EXE: path.join(repoRoot, "target", "release", "arden-code.exe"),
      ARDEN_E2E_RELEASE: "1",
    },
  },
);
process.exit(result.status ?? 1);
