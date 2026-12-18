import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { bundledLanguagesInfo } from "shiki";
import { z } from "zod";

import { codeHighlighter } from "@/features/sessions/items/codeHighlighter";

const app = fileURLToPath(new URL("../..", import.meta.url));
const vite = join(app, "node_modules/vite/bin/vite.js");

const folders: string[] = [];
afterAll(() => Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true }))));

/**
 * Builds the page the way `pnpm build` does, into a folder of its own, and lists what it wrote.
 * Vitest's own variable is left out: under it, the config keeps every page in one chunk.
 */
async function build(mode: "production" | "debug") {
  const outDir = await mkdtemp(join(tmpdir(), "arden-renderer-"));
  folders.push(outDir);
  const { VITEST: _vitest, VITEST_MODE: _mode, ...env } = process.env;
  const output: string[] = [];
  const code = await new Promise<number | null>((resolve) => {
    const child = spawn(
      process.execPath,
      [vite, "build", "--mode", mode, "--outDir", outDir, "--emptyOutDir", "--logLevel", "warn"],
      { cwd: app, env: { ...env, NODE_ENV: "production" } },
    );
    child.stdout.on("data", (chunk: Buffer) => output.push(chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => output.push(chunk.toString()));
    child.on("close", resolve);
  });
  expect(code, output.join("")).toBe(0);
  return readdir(join(outDir, "assets"));
}

/** The release build, made once for the tests that read it. */
let release: Promise<string[]> | undefined;
const releaseFiles = () => (release ??= build("production"));

/** The language a chunk holds, when it is the grammar of one: Rolldown names it after the module. */
function grammarIn(file: string, grammars: Set<string>) {
  const name = file.replace(/-[\w-]{8}\.js$/u, "");
  return grammars.has(name) ? name : undefined;
}

describe("The page's build (F-204, F-361)", () => {
  it("ships no source maps in a release, and only the grammars a reply can use", async () => {
    const files = await releaseFiles();

    expect(files.filter((file) => file.endsWith(".map"))).toEqual([]);

    // A grammar a supported one embeds (Vue's, which has HTML and CSS in it) ships with it.
    const grammarModule = z.object({ default: z.array(z.object({ name: z.string() })) });
    const modules = await Promise.all(
      codeHighlighter
        .getSupportedLanguages()
        .map((language) => import(/* @vite-ignore */ `@shikijs/langs/${language}`)),
    );
    const allowed = new Set(
      modules.flatMap((module) => grammarModule.parse(module).default.map(({ name }) => name)),
    );
    const shiki = new Set(bundledLanguagesInfo.map(({ id }) => id));
    const shipped = files.flatMap((file) => grammarIn(file, shiki) ?? []);

    expect(shipped.filter((grammar) => !allowed.has(grammar))).toEqual([]);
    expect(shipped).toContain("typescript");
  });

  it("keeps the license list and its notices out of the page until About opens them (F-371)", async () => {
    const files = await releaseFiles();

    expect(
      files.filter((file) => /^(?:licenses|notices)\.gen-[\w-]{8}\.js$/u.test(file)),
    ).toHaveLength(2);
  });

  it("keeps the source maps in a debug build, to read a stack trace by", async () => {
    const files = await build("debug");

    expect(files.some((file) => file.endsWith(".js.map"))).toBe(true);
  });
});
