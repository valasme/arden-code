import { defineConfig } from "@playwright/test";

import { isCi } from "../../scripts/ci-flag";

const ci = isCi(process.env);

// These tests drive the real desktop app on Linux, through WebDriver: see e2e-linux/fixtures.ts
// and ADR 0063. They use Playwright as a test runner only; no browser of its own is started.
export default defineConfig({
  testDir: "./e2e-linux",
  // A `.test.ts` is a unit test of a helper, run by Vitest.
  testIgnore: ["*.test.ts"],
  retries: 0,
  workers: 1,
  fullyParallel: false,
  timeout: 60_000,
  maxFailures: ci ? 5 : 0,
  reporter: [["list"]],
});
