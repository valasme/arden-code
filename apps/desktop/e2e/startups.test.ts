import { describe, expect, it } from "vitest";

import { idleCpuPercent } from "./performance";
import { summarizeStarts } from "./startups";

describe("Summarizing the start-up rounds", () => {
  // The gate takes the median round: one start slowed by the machine does not fail it, and one
  // lucky start does not hide that the typical start is slow. The best start is kept alongside.
  it("gates on the median round, keeps the best, and the warm start on the page's share", () => {
    // PR #168's run: the runner's web engine took 856 to 1,538 ms to begin loading the page.
    const summary = summarizeStarts([
      {
        cold: { milliseconds: 3496, pageBeganAfter: 3298 },
        warm: { milliseconds: 1433, pageBeganAfter: 997 },
      },
      {
        cold: { milliseconds: 2600, pageBeganAfter: 2081 },
        warm: { milliseconds: 1517, pageBeganAfter: 1078 },
      },
      {
        cold: { milliseconds: 3279, pageBeganAfter: 2948 },
        warm: { milliseconds: 1905, pageBeganAfter: 1538 },
      },
      {
        cold: { milliseconds: 2211, pageBeganAfter: 1671 },
        warm: { milliseconds: 1261, pageBeganAfter: 925 },
      },
    ]);

    expect(summary).toEqual({
      coldStartMs: 2939.5,
      warmStartMs: 1475,
      warmStartPageMs: 401.5,
      bestColdStartMs: 2211,
      bestWarmStartMs: 1261,
      bestWarmStartPageMs: 336,
    });
  });

  it("takes the page's share from the starts that logged when the page began", () => {
    const summary = summarizeStarts([
      {
        cold: { milliseconds: 1800, pageBeganAfter: 1600 },
        warm: { milliseconds: 900, pageBeganAfter: undefined },
      },
      {
        cold: { milliseconds: 1900, pageBeganAfter: 1700 },
        warm: { milliseconds: 950, pageBeganAfter: 640 },
      },
    ]);

    expect(summary.warmStartPageMs).toBe(310);
  });

  it("puts the page's share past any limit when no start logged when the page began", () => {
    const summary = summarizeStarts([
      {
        cold: { milliseconds: 1800, pageBeganAfter: undefined },
        warm: { milliseconds: 900, pageBeganAfter: undefined },
      },
    ]);

    expect(summary.warmStartPageMs).toBe(Number.POSITIVE_INFINITY);
  });
});

/** Processor seconds by process id, as measureUsage samples them. */
const sample = (entries: [number, number][]) => new Map(entries);

describe("The processor time an idle app used", () => {
  it("adds up what each of the app's processes used between the two samples", () => {
    const result = idleCpuPercent(
      sample([
        [1, 10],
        [2, 4],
      ]),
      sample([
        [1, 10.1],
        [2, 4.1],
      ]),
      20,
    );

    expect(result.percent).toBeCloseTo(1);
    expect(result.exited).toBe(0);
  });

  it("counts a process that started between the samples from its start", () => {
    const result = idleCpuPercent(
      sample([[1, 10]]),
      sample([
        [1, 10.1],
        [3, 0.1],
      ]),
      20,
    );

    expect(result.percent).toBeCloseTo(1);
  });

  // A process that ended took its time with it: the total would drop and the share go negative.
  it("never goes negative when a process ends, and says how many ended", () => {
    const result = idleCpuPercent(
      sample([
        [1, 10],
        [2, 40],
      ]),
      sample([[1, 10.2]]),
      20,
    );

    expect(result.percent).toBeCloseTo(1);
    expect(result.exited).toBe(1);
  });
});
