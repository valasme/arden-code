import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { configDefaults, defineConfig, type TestProjectInlineConfiguration } from "vitest/config";

import { entryChunkBudget } from "./src/tooling/entryChunkBudget";
import { findingTestFrameThroughPage } from "./src/tooling/testFrame";

// The Tauri CLI starts this dev server and expects it at the app's `build.devUrl`: port 1420, or the
// port of its own that `pnpm check:dev-restart` gives both (scripts/check-dev-restart.mjs).
const devPort = Number(process.env["ARDEN_DEV_PORT"] ?? 1420);
// The screenshot tests turn watching off for the server they start (playwright.visual.config.ts):
// nothing changes under it, and a restart in the middle of a run fails the page being loaded.
const watching = process.env["ARDEN_DEV_WATCH"] !== "false";
// Vitest runs this config for its own servers too, and sets VITEST when it does.
const underVitest = process.env["VITEST"] !== undefined;
// The test that starts a dev server of its own: the "dev server" project below runs it.
const devServerTest = "src/app/devServer.test.ts";
// The test that times a settings change against the plan's target: the "benchmark" project runs it.
const benchmarkTest = "src/app/settingsChange.test.tsx";
// The test that builds the page twice, as a release and as a debug build: the "build" project runs it.
const buildTest = "src/tooling/rendererBuild.test.ts";
// Components run in a real Chromium, the same engine family as WebView2. A new object for each project:
// Vitest writes the project's name into its browser instances, so two projects can't share them.
const chromium = (): TestProjectInlineConfiguration["test"] => ({
  setupFiles: ["./src/test/setup.ts"],
  browser: {
    enabled: true,
    headless: true,
    // English (US) whatever the machine's own regional format is: with no Rust to ask, the app
    // writes dates and numbers in the browser's language, and tests expect 26K, not 26 χιλ. on a
    // Greek machine.
    provider: findingTestFrameThroughPage(playwright({ contextOptions: { locale: "en-US" } })),
    instances: [{ browser: "chromium" }],
  },
});

export default defineConfig(({ mode }) => ({
  plugins: [
    // Pages load on demand in the app. In tests they load up front: on demand, the first test to
    // open a page also waits for Vite to compile it, which on a busy CI machine can take longer than
    // the test waits for anything.
    tanstackRouter({ target: "react", autoCodeSplitting: !underVitest }),
    tailwindcss(),
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    // The script the window starts with, in bytes of minified code (ADR 0104). It was 548 kB when
    // the budget was set.
    entryChunkBudget(600_000),
  ],
  resolve: { tsconfigPaths: true },
  // Dependencies used by component tests are bundled up front. Discovering them mid-run makes Vite
  // reload the browser, which breaks tests on a cold cache.
  optimizeDeps: {
    include: [
      "@base-ui/react/alert-dialog",
      "@base-ui/react/autocomplete",
      "@base-ui/react/dialog",
      "@base-ui/react/context-menu",
      "@base-ui/react/direction-provider",
      "@base-ui/react/menu",
      "@base-ui/react/popover",
      "@base-ui/react/radio",
      "@base-ui/react/radio-group",
      "@base-ui/react/select",
      "@base-ui/react/slider",
      "@base-ui/react/switch",
      "@base-ui/react/tooltip",
      "@tanstack/react-query",
      "@tanstack/react-router",
      "@tauri-apps/api/core",
      "@tauri-apps/api/mocks",
      "@tauri-apps/api/window",
      "@testing-library/jest-dom/vitest",
      "@testing-library/react",
      "class-variance-authority",
      "cn",
      "i18next",
      "lucide-react",
      "motion/react",
      "motion/react-m",
      "react",
      "react-dom/client",
      "react-resizable-panels",
      "react-i18next",
      "shiki/core",
      "shiki/engine/javascript",
      "@shikijs/themes/github-light",
      "@shikijs/themes/github-dark",
      "@shikijs/langs/rust",
      "@shikijs/langs/typescript",
      "sonner",
      "streamdown",
      "zod",
      "zustand",
    ],
  },
  clearScreen: false,
  server: {
    port: devPort,
    strictPort: true,
    // What the tests write is not the app: a coverage report or a test's results changing must not
    // reload the page.
    watch: watching
      ? {
          ignored: [
            "**/src-tauri/**",
            "**/coverage/**",
            "**/test-results/**",
            "**/playwright-report/**",
            "**/.vitest/**",
          ],
        }
      : null,
    // Vite compiles a module the first time the page asks for it, and finds its imports only then.
    // A page's code loads when it is first opened, so the first new session after `pnpm dev` waited
    // for its modules to compile one level of imports at a time: over a second (#176). The dev
    // server compiles the app's own modules as it starts instead. Tests load pages up front anyway.
    warmup: {
      clientFiles: underVitest
        ? []
        : ["./src/**/*.{ts,tsx}", "!./src/**/*.test.{ts,tsx}", "!./src/test/**"],
    },
  },
  build: {
    target: "chrome120",
    // WebKitGTK needs -webkit-user-select. A Chromium-only CSS build drops Tailwind's prefix.
    cssTarget: ["chrome120", "safari16.4"],
    // Every file of the page is built into the app. A release ships no source maps (F-361): they
    // are three times the size of the code. The debug build, the one for diagnosing a problem and
    // the one the end-to-end tests run, keeps them, so its stack traces read as the source.
    sourcemap: mode === "debug",
  },
  test: {
    globals: true,
    // A run that finds no test has checked nothing, and fails. To run a selection that may match
    // none on purpose, pass --passWithNoTests.
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          environment: "node",
          include: ["src/**/*.test.ts", "e2e/**/*.test.ts", "e2e-linux/**/*.test.ts"],
          exclude: [...configDefaults.exclude, devServerTest, buildTest],
        },
      },
      {
        // The dev server compiles the whole app as it warms up, on one thread. Run alongside the
        // other projects, it shares the CPU with Chromium and their own dev servers: on the 4-core
        // Windows runner its warmup took 10 to over 30 s instead of 5 to 8 s alone, and failed the
        // test now and then. So it runs after them, on its own.
        extends: true,
        test: {
          name: "dev server",
          environment: "node",
          include: [devServerTest],
          sequence: { groupOrder: 1 },
        },
      },
      {
        extends: true,
        test: {
          name: "components",
          include: ["src/**/*.test.tsx"],
          exclude: [...configDefaults.exclude, benchmarkTest],
          ...chromium(),
        },
      },
      {
        // A benchmark times the app against a target, so it must not share the CPU. Run alongside
        // the component tests, on the 4-core Windows runner, a settings change took a median of 38
        // to 137 ms from one run to the next, and failed the 125 ms gate. So it runs last, on its
        // own, after the dev server test.
        extends: true,
        test: {
          name: "benchmark",
          include: [benchmarkTest],
          sequence: { groupOrder: 2 },
          ...chromium(),
        },
      },
      {
        // Two builds of the whole page take every core for some seconds. They run last, on their
        // own, so the component tests and the benchmark do not share the CPU with them.
        extends: true,
        test: {
          name: "build",
          environment: "node",
          include: [buildTest],
          testTimeout: 180_000,
          sequence: { groupOrder: 3 },
        },
      },
    ],
  },
}));
