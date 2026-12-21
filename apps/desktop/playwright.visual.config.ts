import { defineConfig } from "@playwright/test";

import { isCi } from "../../scripts/ci-flag";

const ci = isCi(process.env);

// Screenshot and interaction tests of the design system page, in a plain browser. The Rust side is
// not needed: the page makes no calls to it. The screenshots' baselines are Windows' own (fonts and
// antialiasing differ by platform), so elsewhere only the interaction tests run.
export default defineConfig({
  testDir: "./visual",
  ...(process.platform === "win32" ? {} : { grepInvert: /@screenshot/ }),
  timeout: 60_000,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:1420",
    viewport: { width: 1100, height: 900 },
  },
  expect: {
    toHaveScreenshot: { maxDiffPixelRatio: 0.01 },
  },
  webServer: {
    // Vite itself, not through pnpm: on Linux, pnpm left Vite running when Playwright stopped it,
    // and the run never ended.
    command: "node node_modules/vite/bin/vite.js",
    // On the Windows runner a page load now and then met a server that was restarting, though no
    // file had changed (#416).
    env: { ARDEN_DEV_WATCH: "false" },
    url: "http://localhost:1420",
    reuseExistingServer: !ci,
    timeout: 120_000,
  },
});
