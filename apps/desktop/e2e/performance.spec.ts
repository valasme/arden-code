/* oxlint-disable no-await-in-loop -- each start is measured after the last one has ended */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isCi } from "../../../scripts/ci-flag";

import { expect, test } from "./fixtures";
import { idleCpuPercent, measureUsage, type StartTimer, startTimer } from "./performance";
import { median, type StartRound, summarizeStarts } from "./startups";

// Measures the release build against the targets in the plan (section 11) and fails when a
// measurement that has a gate is past its target by more than the safety margin. Run it with
// `pnpm test:perf`; docs/performance.md says what is measured and how.
//
// The app is only ever looked at from outside (see performance.ts): a release build opens no
// debugging port, and nothing here may depend on one.
test.skip(process.env["ARDEN_E2E_PERF"] !== "1", "needs a release build: run pnpm test:perf");

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/**
 * The plan's targets. A measurement with a gate fails the check when it is past its target by more
 * than the margin; the others are reported, next to their targets, and never fail it. Applying a
 * settings change is measured by the UI tests (`src/app/settingsChange.test.tsx`), in the page.
 */
const measurements = {
  coldStartMs: {
    label: "Cold start to a shown window (median of the rounds)",
    unit: "ms",
    target: 1000,
    gated: true,
  },
  bestColdStartMs: {
    label: "Cold start to a shown window (best of the rounds)",
    unit: "ms",
    target: 1000,
    gated: false,
  },
  // The web engine's own start is most of a warm start, and on a slow CI runner it alone can take
  // the whole margin, so the gate is on the part the app controls (ADR 0055).
  warmStartMs: {
    label: "Warm start to a shown window (median of the rounds)",
    unit: "ms",
    target: 400,
    gated: false,
  },
  bestWarmStartMs: {
    label: "Warm start to a shown window (best of the rounds)",
    unit: "ms",
    target: 400,
    gated: false,
  },
  warmStartPageMs: {
    label: "Warm start, from the page beginning to load to a shown window (median of the rounds)",
    unit: "ms",
    target: 200,
    gated: true,
  },
  bestWarmStartPageMs: {
    label: "Warm start, from the page beginning to load to a shown window (best of the rounds)",
    unit: "ms",
    target: 200,
    gated: false,
  },
  idleMemoryMb: { label: "Idle memory, web engine included", unit: "MB", target: 200, gated: true },
  idleCpuPercent: { label: "Idle CPU, of one core", unit: "%", target: 1, gated: false },
} as const;

type Name = keyof typeof measurements;
const names = [
  "coldStartMs",
  "bestColdStartMs",
  "warmStartMs",
  "bestWarmStartMs",
  "warmStartPageMs",
  "bestWarmStartPageMs",
  "idleMemoryMb",
  "idleCpuPercent",
] as const satisfies readonly Name[];

/**
 * How far past a target a measurement may go before it fails. A shared CI machine is slower and
 * noisier than the one the targets are for, so it gets more room: the GitHub runner's web engine
 * takes about a second longer to set up a new folder, and a cold start there takes about 1.9 s where
 * a developer's machine takes 0.7 s. Set ARDEN_PERF_MARGIN to change it.
 */
const margin = Number(process.env["ARDEN_PERF_MARGIN"] ?? (isCi(process.env) ? 2.5 : 1.25));

/** How many times the app is started, cold and then warm, for the start-up measurements. */
const rounds = 4;

const results: Partial<Record<Name, number>> = {};
/** Every start-up round, kept with the results so a slow typical start can be seen. */
const startRounds: StartRound[] = [];

function check(name: Name) {
  const { target, gated } = measurements[name];
  const value = results[name];
  if (!gated || value === undefined) return;
  const limit = target * margin;
  expect(
    value,
    `${name} was ${value.toFixed(1)}, the target is ${target} and it fails past ${limit.toFixed(0)}`,
  ).toBeLessThanOrEqual(limit);
}

function report(): string {
  const rows = names.map((name) => {
    const { label, unit, target, gated } = measurements[name];
    const value = results[name];
    const result = value === undefined ? "not measured" : `${value.toFixed(1)} ${unit}`;
    const status =
      value === undefined
        ? ""
        : value <= target
          ? "within the target"
          : gated
            ? value <= target * margin
              ? "over the target, within the margin"
              : "**over the margin**"
            : "over the target (reported, not gated)";
    return `| ${label} | ${result} | ${target} ${unit} | ${status} |`;
  });
  return [
    `### Performance of the release build (a gated measurement fails past its target times ${margin})`,
    "",
    "| Measurement | Result | Target | |",
    "|---|---|---|---|",
    ...rows,
    "",
    "Applying a settings change and the 10,000-message session are measured by the UI tests.",
    "",
  ].join("\n");
}

/** A new, empty folder for the app's files, the web engine's too: a first start on a machine. */
function newDataDir() {
  return mkdtempSync(path.join(tmpdir(), "arden-perf-data-"));
}

function removeDataDir(dataDir: string) {
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

test.describe.configure({ mode: "serial" });

test.describe("performance of the release build", () => {
  let timer: StartTimer;

  test.beforeAll(async () => {
    timer = await startTimer();
  });

  test.afterAll(() => {
    timer.stop();
    const table = report();
    console.log(`\n${table}`);
    mkdirSync(path.join(repoRoot, "target"), { recursive: true });
    writeFileSync(
      path.join(repoRoot, "target", "performance.json"),
      JSON.stringify({ margin, measurements, results, rounds: startRounds }, null, 2),
    );
    const summary = process.env["GITHUB_STEP_SUMMARY"];
    if (summary) appendFileSync(summary, `${table}\n`);
  });

  test("starts, cold and warm, in the time the plan allows", async () => {
    test.setTimeout(180_000);
    const starts: StartRound[] = [];
    for (let round = 0; round < rounds; round += 1) {
      const dataDir = newDataDir();
      try {
        // A new web engine folder and new settings: the first start on a machine.
        const first = await timer.start(dataDir);
        await timer.close(first);
        // Again, with everything the first start left behind.
        const second = await timer.start(dataDir);
        await timer.close(second);
        starts.push({
          cold: { milliseconds: first.milliseconds, pageBeganAfter: first.pageBeganAfter },
          warm: { milliseconds: second.milliseconds, pageBeganAfter: second.pageBeganAfter },
        });
        // Where the time goes: until the web engine begins to load the page, and the rest.
        console.log(
          `  round ${round + 1}: cold ${first.milliseconds} ms (page began after ${first.pageBeganAfter ?? "?"} ms), warm ${second.milliseconds} ms (page began after ${second.pageBeganAfter ?? "?"} ms)`,
        );
      } finally {
        removeDataDir(dataDir);
      }
    }
    // The gate takes the median round (see summarizeStarts); the best is reported beside it.
    startRounds.splice(0, startRounds.length, ...starts);
    Object.assign(results, summarizeStarts(starts));
    const cold = starts.map((round) => round.cold.milliseconds);
    const warm = starts.map((round) => round.warm.milliseconds);
    console.log(
      `cold starts: ${cold.join(", ")} ms (median ${Math.round(median(cold))}); warm starts: ${warm.join(", ")} ms (median ${Math.round(median(warm))})`,
    );

    check("coldStartMs");
    expect(
      Number.isFinite(results.warmStartPageMs),
      "no warm start logged when its page began loading, so the page's share cannot be measured",
    ).toBe(true);
    check("warmStartPageMs");
  });

  test("sits idle without using much memory or the processor", async () => {
    test.setTimeout(150_000);
    const dataDir = newDataDir();
    try {
      // A start that fails ends its app itself (see startTimer).
      const app = await timer.start(dataDir);
      try {
        // The web engine is still starting helpers for a few seconds after the window is up.
        await new Promise((resolve) => setTimeout(resolve, 8000));

        // A process that ends during a sample takes its processor time with it, so a sample with
        // one is taken again, up to three times, and says so if it never comes out whole.
        let idle = { percent: Number.POSITIVE_INFINITY, exited: 0 };
        let processes = 0;
        for (let attempt = 1; attempt <= 3; attempt += 1) {
          const before = measureUsage(app.pid);
          const measuredFrom = Date.now();
          await new Promise((resolve) => setTimeout(resolve, 20_000));
          const after = measureUsage(app.pid);
          idle = idleCpuPercent(
            before.cpuSeconds,
            after.cpuSeconds,
            (Date.now() - measuredFrom) / 1000,
          );
          results.idleMemoryMb = after.memoryMb;
          processes = after.processes;
          if (idle.exited === 0) break;
          console.log(`idle: ${idle.exited} processes ended during sample ${attempt}`);
        }
        results.idleCpuPercent = idle.percent;
        console.log(
          `idle: ${processes} processes${idle.exited > 0 ? `, ${idle.exited} ended during the last sample, so the processor share undercounts` : ""}`,
        );

        check("idleMemoryMb");
        check("idleCpuPercent");
      } finally {
        await timer.close(app);
      }
    } finally {
      removeDataDir(dataDir);
    }
  });
});
