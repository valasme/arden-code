// Fails when a JavaScript package has a security advisory that no dated exception allows, as
// `cargo deny` does for the Rust crates (ADR 0020). Each advisory says whether it reaches the
// renderer at run time, through one of the app's own dependencies, or only a build tool. An
// exception in js-advisories.json names the advisory, why it may stay, and the last day it may:
// after that the check fails again, so each one is looked at again. CI runs it in the Audit job.
//
//   node scripts/js-advisories.ts

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** One advisory, with every dependency path that reaches the package it is about. */
export interface Advisory {
  id: string;
  module: string;
  severity: string;
  title: string;
  paths: string[];
}

/** An advisory allowed to stay until the end of `until`, a date as YYYY-MM-DD. */
export interface AdvisoryException {
  id: string;
  package: string;
  until: string;
  reason: string;
}

/** Where a package is used: in the renderer the app ships, or only in building and testing it. */
export type Use = "runtime" | "build";

/** The workspace package that `pnpm audit` names the renderer by. */
const renderer = "apps__desktop";

/**
 * Whether a package reaches the renderer at run time: true when one of its paths starts at one of
 * the renderer's own dependencies (`dependencies`, not `devDependencies`). Every other path is a
 * build tool's: a dev dependency, the repository's own tools, or the brand package.
 */
export function useOf(paths: readonly string[], runtime: ReadonlySet<string>): Use {
  const reachesRuntime = paths.some((path) => {
    const [importer, dependency] = path.split(">");
    return importer === renderer && dependency !== undefined && runtime.has(dependency);
  });
  return reachesRuntime ? "runtime" : "build";
}

/** A field of a parsed JSON value, or undefined when the value is not an object. */
const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;

/** A field that must be text; anything else means the report is not what this script reads. */
function text(value: unknown, name: string): string {
  const found = field(value, name);
  if (typeof found !== "string") throw new Error(`${name} is not text in ${JSON.stringify(value)}`);
  return found;
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];

/** The advisories in `pnpm audit --json`'s report, one per GHSA id, with all their paths. */
export function advisoriesFrom(report: unknown): Advisory[] {
  const byId = new Map<string, Advisory>();
  const entries = field(report, "advisories");
  for (const entry of Object.values(
    typeof entries === "object" && entries !== null ? entries : {},
  )) {
    const findings = field(entry, "findings");
    const paths = (Array.isArray(findings) ? findings : []).flatMap((finding) =>
      strings(field(finding, "paths")),
    );
    const id = text(entry, "github_advisory_id");
    const known = byId.get(id);
    if (known) {
      known.paths.push(...paths);
    } else {
      byId.set(id, {
        id,
        module: text(entry, "module_name"),
        severity: text(entry, "severity"),
        title: text(entry, "title"),
        paths,
      });
    }
  }
  return [...byId.values()];
}

/** The exceptions in js-advisories.json. */
export function exceptionsFrom(file: unknown): AdvisoryException[] {
  const listed = field(file, "exceptions");
  return (Array.isArray(listed) ? listed : []).map((exception: unknown) => {
    const until = text(exception, "until");
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(until)) throw new Error(`until is not a day: ${until}`);
    return {
      id: text(exception, "id"),
      package: text(exception, "package"),
      until,
      reason: text(exception, "reason"),
    };
  });
}

/** The end of an exception's last day, in UTC. */
const endOf = (day: string) => new Date(`${day}T23:59:59.999Z`);

/**
 * What the check says: `failures` fail it, `excepted` are allowed for now. An advisory fails with
 * no exception or with one whose last day has passed; an exception that no advisory needs fails
 * too, so the list says only what is true.
 */
export function judgeAdvisories({
  advisories,
  exceptions,
  runtime,
  today,
}: {
  advisories: readonly Advisory[];
  exceptions: readonly AdvisoryException[];
  runtime: ReadonlySet<string>;
  today: Date;
}): { failures: string[]; excepted: string[] } {
  const failures: string[] = [];
  const excepted: string[] = [];
  for (const advisory of advisories) {
    const what = `${advisory.id} (${advisory.severity}, ${useOf(advisory.paths, runtime)}): ${advisory.module}`;
    const exception = exceptions.find((candidate) => candidate.id === advisory.id);
    if (!exception) {
      failures.push(
        `${what}, ${advisory.title}. Update it, or add a dated exception to js-advisories.json.`,
      );
    } else if (endOf(exception.until) < today) {
      failures.push(
        `${what}, ${advisory.title}. Its exception ended on ${exception.until}: update it, or look again and move the date.`,
      );
    } else {
      excepted.push(`${what}, until ${exception.until}. ${exception.reason}`);
    }
  }
  for (const exception of exceptions) {
    if (!advisories.some((advisory) => advisory.id === exception.id)) {
      failures.push(
        `${exception.id} (${exception.package}) is excepted, but no advisory needs it now: remove it from js-advisories.json.`,
      );
    }
  }
  return { failures, excepted };
}

/** A JSON file of the repository, by its path from the root. */
const read = (path: string): unknown =>
  JSON.parse(readFileSync(new URL(path, new URL("..", import.meta.url)), "utf8"));

function main() {
  const exceptions = exceptionsFrom(read("js-advisories.json"));
  const dependencies = field(read("apps/desktop/package.json"), "dependencies");
  const runtime = new Set(
    Object.keys(typeof dependencies === "object" && dependencies ? dependencies : {}),
  );
  // pnpm audit exits with 1 when it finds anything; its report is what counts. Through the shell,
  // where Windows finds pnpm's .cmd; the command has no arguments to quote.
  const audit = spawnSync("pnpm audit --json", { encoding: "utf8", shell: true });
  if (audit.stdout.trim() === "") {
    process.stderr.write(`pnpm audit gave no report.\n${audit.stderr}`);
    process.exit(1);
  }
  const report: unknown = JSON.parse(audit.stdout);
  const error = field(report, "error");
  if (error !== undefined) {
    process.stderr.write(`pnpm audit failed: ${JSON.stringify(error)}\n`);
    process.exit(1);
  }
  const { failures, excepted } = judgeAdvisories({
    advisories: advisoriesFrom(report),
    exceptions,
    runtime,
    today: new Date(),
  });
  for (const line of excepted) process.stdout.write(`Excepted: ${line}\n`);
  if (failures.length > 0) {
    for (const line of failures) process.stderr.write(`${line}\n`);
    process.exit(1);
  }
  process.stdout.write("No JavaScript advisory without a dated exception.\n");
}

if (import.meta.main) main();
