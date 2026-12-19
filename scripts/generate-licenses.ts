// Lists the open-source packages Arden Code is built with and their licenses, for the About page.
//
//   pnpm licenses:build   writes licenses.gen.json and notices.gen.json in apps/desktop/src/features/settings
//   pnpm licenses:check   fails when either is out of date
//
// Each package comes with the license, copying and notice files it ships, word for word (F-201): a
// license's name alone is not what most licenses ask to be passed on.
//
// The list comes from the dependencies themselves (pnpm for the interface, Cargo for Rust), so it
// changes only when a dependency does. Paths on this machine are never written.
//
// pnpm lists packages differently from one version to the next, so the list is read with the
// version the repository pins in package.json (`packageManager`), and the script stops when the
// pnpm on PATH is another one (F-448). Corepack runs the pinned one: `corepack pnpm licenses:build`.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.join(root, "apps/desktop/src/features/settings/licenses.gen.json");
/** The texts of the packages' license and notice files, each kept once. */
const noticesOutput = path.join(root, "apps/desktop/src/features/settings/notices.gen.json");

interface Package {
  name: string;
  version: string;
  license: string;
  kind: "npm" | "crate";
}

/** A license, copying or notice file of a package, as the package ships it. */
interface NoticeFile {
  file: string;
  text: string;
}

/** A file whose name says it holds a license or a notice: LICENSE, LICENSE-MIT, NOTICE.txt, COPYING. */
const noticeName = /^(?:licen[cs]e|copying|copyright|notice)(?:[-._ ].*)?$/iu;
/** Code that only names a license, such as license.js, is not one. */
const codeExtension = /\.(?:[cm]?[jt]s|json|rs|html?|css|py|sh)$/iu;

/** The license and notice files at the top of a package's folder, with their text as written. */
export function noticeFilesIn(folder: string): NoticeFile[] {
  return readdirSync(folder, { withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && noticeName.test(entry.name) && !codeExtension.test(entry.name),
    )
    .map((entry) => ({
      file: entry.name,
      text: readFileSync(path.join(folder, entry.name), "utf8").replaceAll("\r\n", "\n").trim(),
    }))
    .toSorted((a, b) => a.file.localeCompare(b.file, "en"));
}

/** A package as the About page lists it: its notices name texts kept once, in the texts file. */
interface Listed extends Package {
  notices: { file: string; text: string }[];
}

/**
 * The packages and their notices, ready to write. A text shared by many packages (an Apache
 * license, word for word) is kept once, under an id made from it.
 */
export function catalogueOf(found: (Package & { files: NoticeFile[] })[]) {
  const texts: Record<string, string> = {};
  const packages: Listed[] = unique(found).map(({ name, version, license, kind, files }) => ({
    name,
    version,
    license,
    kind,
    notices: files.map(({ file, text }) => {
      const id = createHash("sha256").update(text).digest("hex").slice(0, 12);
      texts[id] = text;
      return { file, text: id };
    }),
  }));
  return { packages, texts };
}

// pnpm is a script on Windows and needs a shell to start. Cargo is not, and its arguments (a format
// with a | in it) must not be read by one.
function run(command: string, args: string[]) {
  return execFileSync(command, args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    shell: command === "pnpm" && process.platform === "win32",
  });
}

/** The pnpm version package.json pins, as in `pnpm@12.6.0`. */
function pinnedPnpm() {
  const manifest: unknown = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const pinned =
    typeof manifest === "object" &&
    manifest !== null &&
    "packageManager" in manifest &&
    typeof manifest.packageManager === "string"
      ? manifest.packageManager
      : "";
  const match = /^pnpm@(\d+\.\d+\.\d+)/u.exec(pinned);
  if (!match?.[1]) throw new Error("package.json pins no pnpm version in packageManager.");
  return match[1];
}

/** Stops unless the pnpm on PATH is the pinned one. */
function checkPnpm() {
  const wanted = pinnedPnpm();
  const found = run("pnpm", ["--version"]).trim();
  if (found !== wanted) {
    throw new Error(
      `The license list needs pnpm ${wanted}, the version package.json pins, and found ${found} ` +
        "on PATH. Run it with the pinned one: corepack pnpm licenses:build (or licenses:check).",
    );
  }
}

/** A package as `pnpm licenses list --json` describes it: its versions, and a folder for each. */
function isNpmListing(
  value: unknown,
): value is { name: string; versions: string[]; paths: string[] } {
  return (
    typeof value === "object" &&
    value !== null &&
    "name" in value &&
    typeof value.name === "string" &&
    "versions" in value &&
    Array.isArray(value.versions) &&
    "paths" in value &&
    Array.isArray(value.paths)
  );
}

/** The packages the interface is built with, from pnpm, with the files in their folders. */
function npmPackages() {
  const byLicense: unknown = JSON.parse(
    run("pnpm", ["--filter", "@arden/desktop", "licenses", "list", "--prod", "--json"]),
  );
  if (typeof byLicense !== "object" || byLicense === null) {
    throw new Error("pnpm listed no licenses.");
  }
  const found: (Package & { files: NoticeFile[] })[] = [];
  for (const [license, packages] of Object.entries(byLicense)) {
    if (!Array.isArray(packages)) throw new Error(`pnpm listed no packages under ${license}.`);
    for (const { name, versions, paths } of packages.filter(isNpmListing)) {
      versions.forEach((version, at) => {
        const folder = paths[at];
        if (!folder) throw new Error(`pnpm gave no folder for ${name}@${version}.`);
        found.push({ name, version, license, kind: "npm", files: noticeFilesIn(folder) });
      });
    }
  }
  return found;
}

/** A package as `cargo metadata` describes it, with the fields read here. */
function isCargoPackage(
  value: unknown,
): value is { name: string; version: string; manifest_path: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "name" in value &&
    "version" in value &&
    "manifest_path" in value &&
    typeof value.manifest_path === "string"
  );
}

/** Where Cargo keeps each crate it has downloaded, by `name@version`. */
function crateFolders() {
  const metadata: unknown = JSON.parse(
    run("cargo", ["metadata", "--format-version", "1", "--locked", "--color", "never"]),
  );
  const packages =
    typeof metadata === "object" && metadata !== null && "packages" in metadata
      ? metadata.packages
      : undefined;
  if (!Array.isArray(packages)) throw new Error("cargo metadata listed no packages.");
  return new Map(
    packages
      .filter(isCargoPackage)
      .map((item) => [`${item.name}@${item.version}`, path.dirname(item.manifest_path)]),
  );
}

/** The platforms the app is built for (ADR 0057). Each has crates of its own, such as GTK's on Linux. */
const targets = ["x86_64-pc-windows-msvc", "x86_64-unknown-linux-gnu"];

/** The crates the app is built with for one target. The app's own crates are left out. */
function cratesFor(target: string): Package[] {
  const tree = run("cargo", [
    "tree",
    "-p",
    "arden-desktop",
    "-e",
    "normal",
    "--prefix",
    "none",
    "--target",
    target,
    "--format",
    "{p}|{l}",
    "--locked",
    // CI sets CARGO_TERM_COLOR=always, and colors would end up in the list.
    "--color",
    "never",
  ]);
  const found: Package[] = [];
  for (const line of tree.split(/\r?\n/u)) {
    const match = /^(\S+) v(\S+)(?: \(([^)]*)\))?(?: \(\*\))?\|(.*)$/u.exec(line.trim());
    if (!match) continue;
    const [, name = "", version = "", source, rawLicense = ""] = match;
    // Cargo marks a package it has shown already with "(*)" at the end of the line, after the
    // format, so the mark lands in the license. Which entry gets it depends on the order the trees
    // are walked, which differs between machines: it is left out.
    const license = rawLicense.replace(/ \(\*\)$/u, "");
    // Packages of this repository show their folder; packages from a registry do not.
    if (source && /[\\/]/u.test(source)) continue;
    found.push({ name, version, license: license.trim() || "See the package", kind: "crate" });
  }
  return found;
}

function isPackage(value: unknown): value is Package {
  return (
    typeof value === "object" &&
    value !== null &&
    ["name", "version", "license", "kind"].every((field) => field in value)
  );
}

const key = (item: Package) => `${item.kind}:${item.name}@${item.version} (${item.license})`;

/** Each package once, in the order the About page lists them. */
function unique<T extends Package>(list: T[]): T[] {
  const seen = new Map<string, T>();
  for (const item of list) seen.set(`${item.kind}:${item.name}@${item.version}`, item);
  return [...seen.values()].toSorted(
    (a, b) =>
      a.name.localeCompare(b.name, "en") ||
      a.version.localeCompare(b.version, "en", { numeric: true }),
  );
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

function main() {
  checkPnpm();
  const folders = crateFolders();
  const crates = targets.flatMap(cratesFor).map((item) => {
    const folder = folders.get(`${item.name}@${item.version}`);
    if (!folder) throw new Error(`Cargo has no folder for ${item.name}@${item.version}.`);
    return Object.assign(item, { files: noticeFilesIn(folder) });
  });
  const { packages, texts } = catalogueOf([...npmPackages(), ...crates]);
  const files = [
    { file: output, text: json(packages) },
    { file: noticesOutput, text: json(texts) },
  ];

  if (process.argv.includes("--check")) {
    const stale = files.filter(
      ({ file, text }) => readFileSync(file, "utf8").replaceAll("\r\n", "\n") !== text,
    );
    if (stale.length > 0) {
      console.error(
        `${stale.map(({ file }) => path.basename(file)).join(" and ")} out of date. ` +
          "Run `pnpm licenses:build` and commit the result.",
      );
      // Say which packages differ, so a mismatch on another machine can be understood from its log.
      const now = new Set(packages.map(key));
      const written: unknown = JSON.parse(readFileSync(output, "utf8"));
      const before = new Set(Array.isArray(written) ? written.filter(isPackage).map(key) : []);
      for (const item of now) if (!before.has(item)) console.error(`  new: ${item}`);
      for (const item of before) if (!now.has(item)) console.error(`  gone: ${item}`);
      process.exit(1);
    }
    console.log("The license list and its notices are up to date.");
  } else {
    for (const { file, text } of files) {
      writeFileSync(file, text);
      console.log(`wrote ${path.relative(root, file)} (${Math.round(text.length / 1000)} kB)`);
    }
  }
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
