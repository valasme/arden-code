// What `pnpm check` runs, what CI runs, and what the contributor docs say about both. A check that CI
// runs and `pnpm check` does not is named in docs/dev-setup.md, so a contributor knows to run it.

import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";

const root = new URL("../../../../", import.meta.url);

function read(file: string): string {
  return readFileSync(new URL(file, root), "utf8");
}

const ci = z
  .object({
    jobs: z.record(
      z.string(),
      z.object({ steps: z.array(z.object({ run: z.string().optional() })).optional() }),
    ),
  })
  .parse(parse(read(".github/workflows/ci.yml")));

const scripts = z
  .object({ scripts: z.record(z.string(), z.string()) })
  .parse(JSON.parse(read("package.json"))).scripts;

/** The root scripts a command line runs: `pnpm lint`, or `pnpm --filter @arden/desktop test:perf`. */
function pnpmScripts(command: string): string[] {
  return [...command.matchAll(/\bpnpm (?:--filter \S+ )?([\w:-]+)/g)]
    .map((match) => match[1] ?? "")
    .filter((name) => !["install", "exec"].includes(name));
}

function runBy(jobId: string): string[] {
  const steps = ci.jobs[jobId]?.steps;
  if (steps === undefined) throw new Error(`CI has no job ${jobId}`);
  return steps.flatMap((step) => pnpmScripts(step.run ?? ""));
}

const inCheck = new Set(pnpmScripts(scripts.check ?? ""));
const devSetup = read("docs/dev-setup.md");

describe("The local check", () => {
  it.each(
    [...new Set([...runBy("check"), ...runBy("check-linux")])].filter((name) => !inCheck.has(name)),
  )("names pnpm %s, which CI runs and pnpm check does not, in the dev setup", (name) => {
    expect(devSetup).toContain(`pnpm ${name}`);
  });

  it("is not said to run everything CI runs", () => {
    for (const file of ["CONTRIBUTING.md", "docs/dev-setup.md"]) {
      expect(read(file)).not.toMatch(/(everything|every check) CI runs/);
    }
  });
});

describe("CI", () => {
  // Neither check depends on the platform, so each job runs both.
  it.each(["check", "check-linux"])("%s checks the brand files and the license list", (jobId) => {
    expect(runBy(jobId)).toEqual(expect.arrayContaining(["brand:check", "licenses:check"]));
  });
});
