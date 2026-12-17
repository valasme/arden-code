import { describe, expect, it } from "vitest";

import {
  type Advisory,
  advisoriesFrom,
  exceptionsFrom,
  judgeAdvisories,
  useOf,
} from "../../../../scripts/js-advisories";

const runtime = new Set(["@tanstack/react-router", "react"]);

const routerAdvisory: Advisory = {
  id: "GHSA-97r2-qh9m-474h",
  module: "seroval",
  severity: "high",
  title: "Prototype pollution",
  paths: ["apps__desktop>@tanstack/react-router>@tanstack/router-core>seroval"],
};

const toolAdvisory: Advisory = {
  id: "GHSA-3924-r96c-gp9w",
  module: "minimatch",
  severity: "low",
  title: "ReDoS",
  paths: ["apps__desktop>i18next-cli>glob>minimatch"],
};

const today = new Date("2026-12-17");

describe("A JavaScript advisory's use", () => {
  it("is the runtime's when a path reaches it through one of the renderer's own dependencies", () => {
    expect(useOf(routerAdvisory.paths, runtime)).toBe("runtime");
  });

  it("is a build tool's when every path comes through a dev dependency or another package", () => {
    expect(useOf(toolAdvisory.paths, runtime)).toBe("build");
    expect(useOf([".>@commitlint/cli>semver", "brand>vitest>vite"], runtime)).toBe("build");
  });
});

describe("The JavaScript advisory check", () => {
  it("fails on an advisory with no exception, saying what it is and where it is used", () => {
    const { failures } = judgeAdvisories({
      advisories: [routerAdvisory],
      exceptions: [],
      runtime,
      today,
    });

    expect(failures).toEqual([
      "GHSA-97r2-qh9m-474h (high, runtime): seroval, Prototype pollution. Update it, or add a dated exception to js-advisories.json.",
    ]);
  });

  it("passes an advisory excepted until a later date, and lists it", () => {
    const result = judgeAdvisories({
      advisories: [toolAdvisory],
      exceptions: [
        {
          id: "GHSA-3924-r96c-gp9w",
          package: "minimatch",
          until: "2027-01-31",
          reason: "No fixed glob yet.",
        },
      ],
      runtime,
      today,
    });

    expect(result.failures).toEqual([]);
    expect(result.excepted).toEqual([
      "GHSA-3924-r96c-gp9w (low, build): minimatch, until 2027-01-31. No fixed glob yet.",
    ]);
  });

  it("fails an exception whose date has passed", () => {
    const { failures } = judgeAdvisories({
      advisories: [toolAdvisory],
      exceptions: [
        {
          id: "GHSA-3924-r96c-gp9w",
          package: "minimatch",
          until: "2026-12-16",
          reason: "No fixed glob yet.",
        },
      ],
      runtime,
      today,
    });

    expect(failures).toEqual([
      "GHSA-3924-r96c-gp9w (low, build): minimatch, ReDoS. Its exception ended on 2026-12-16: update it, or look again and move the date.",
    ]);
  });

  it("still holds an exception on its last day", () => {
    const { failures } = judgeAdvisories({
      advisories: [toolAdvisory],
      exceptions: [
        { id: "GHSA-3924-r96c-gp9w", package: "minimatch", until: "2026-12-17", reason: "-" },
      ],
      runtime,
      today,
    });

    expect(failures).toEqual([]);
  });

  it("fails an exception that no advisory needs any more, so the list stays true", () => {
    const { failures } = judgeAdvisories({
      advisories: [],
      exceptions: [
        { id: "GHSA-3924-r96c-gp9w", package: "minimatch", until: "2027-01-31", reason: "-" },
      ],
      runtime,
      today,
    });

    expect(failures).toEqual([
      "GHSA-3924-r96c-gp9w (minimatch) is excepted, but no advisory needs it now: remove it from js-advisories.json.",
    ]);
  });
});

describe("pnpm audit's report", () => {
  it("gives one advisory per GHSA id, with every path that reaches it", () => {
    const report = {
      advisories: {
        "1": {
          github_advisory_id: "GHSA-4w7w-5xrc-9h26",
          module_name: "undici",
          severity: "high",
          title: "Smuggling",
          findings: [{ paths: ["brand>vitest>jsdom>undici"] }],
        },
        "2": {
          github_advisory_id: "GHSA-4w7w-5xrc-9h26",
          module_name: "undici",
          severity: "high",
          title: "Smuggling",
          findings: [{ paths: ["apps__desktop>shadcn>undici"] }],
        },
      },
    };

    expect(advisoriesFrom(report)).toEqual([
      {
        id: "GHSA-4w7w-5xrc-9h26",
        module: "undici",
        severity: "high",
        title: "Smuggling",
        paths: ["brand>vitest>jsdom>undici", "apps__desktop>shadcn>undici"],
      },
    ]);
  });
});

describe("js-advisories.json", () => {
  it("gives each exception with its advisory, package, last day and reason", () => {
    const exception = {
      id: "GHSA-3924-r96c-gp9w",
      package: "minimatch",
      until: "2027-01-31",
      reason: "No fixed glob yet.",
    };

    expect(exceptionsFrom({ exceptions: [exception] })).toEqual([exception]);
  });

  it("refuses an exception with no last day, or one that is not a day", () => {
    const exception = { id: "GHSA-1", package: "minimatch", reason: "-" };

    expect(() => exceptionsFrom({ exceptions: [exception] })).toThrow(/until/u);
    expect(() => exceptionsFrom({ exceptions: [{ ...exception, until: "next month" }] })).toThrow(
      /not a day/u,
    );
  });
});
