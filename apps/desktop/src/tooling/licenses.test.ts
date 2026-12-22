import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

import { catalogueOf, noticeFilesIn } from "../../../../scripts/generate-licenses";

const script = fileURLToPath(new URL("../../../../scripts/generate-licenses.ts", import.meta.url));

// Windows names it Path, and a second key in another case would reach the program as well.
const pathKey = Object.keys(process.env).find((name) => name.toUpperCase() === "PATH") ?? "PATH";

/** A folder with a `pnpm` that only says it is the given version, on Windows and on Linux. */
async function fakePnpm(version: string) {
  const folder = await mkdtemp(join(tmpdir(), "arden-pnpm-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, "pnpm.cmd"), `@echo ${version}\r\n`);
  await writeFile(join(folder, "pnpm"), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
  return folder;
}

describe("Generating the license notices (F-448)", () => {
  it("refuses a pnpm other than the one the repository pins, and says how to run that one", async () => {
    const folder = await fakePnpm("9.0.0");

    const run = spawnSync(process.execPath, [script, "--check"], {
      env: { ...process.env, [pathKey]: `${folder}${delimiter}${process.env[pathKey] ?? ""}` },
      encoding: "utf8",
    });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain("needs pnpm 12.10.1, the version package.json pins");
    expect(run.stderr).toContain("found 9.0.0");
    expect(run.stderr).toContain("corepack pnpm licenses:build");
  });
});

/** A package's folder, with the files given. */
async function packageFolder(files: Record<string, string>) {
  const folder = await mkdtemp(join(tmpdir(), "arden-package-"));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  await mkdir(join(folder, "LICENSES"));
  await Promise.all(
    Object.entries(files).map(([file, text]) => writeFile(join(folder, file), text)),
  );
  return folder;
}

describe("A package's notices (F-201)", () => {
  it("are its license, copying and notice files, as the package ships them", async () => {
    const folder = await packageFolder({
      "LICENSE-APACHE": "Apache License\r\nVersion 2.0\r\n",
      "LICENSE-MIT": "MIT License\n\nCopyright (c) The Authors\n",
      NOTICE: "This product includes software from Example.\n",
      "COPYING.txt": "Copying permission\n",
      "license.js": "module.exports = 'MIT';",
      "README.md": "# Example",
      "index.js": "",
    });

    expect(noticeFilesIn(folder)).toEqual([
      { file: "COPYING.txt", text: "Copying permission" },
      { file: "LICENSE-APACHE", text: "Apache License\nVersion 2.0" },
      { file: "LICENSE-MIT", text: "MIT License\n\nCopyright (c) The Authors" },
      { file: "NOTICE", text: "This product includes software from Example." },
    ]);
  });

  it("are none when the package ships no such file", async () => {
    expect(noticeFilesIn(await packageFolder({ "index.js": "" }))).toEqual([]);
  });
});

describe("The notices the app ships (F-201)", () => {
  const mit = "MIT License\n\nCopyright (c) The Authors";

  it("keep a text once however many packages have it, and give each package its own", () => {
    const { packages, texts } = catalogueOf([
      {
        name: "b",
        version: "1.0.0",
        license: "MIT",
        kind: "npm",
        files: [{ file: "LICENSE", text: mit }],
      },
      {
        name: "a",
        version: "2.0.0",
        license: "MIT",
        kind: "crate",
        files: [{ file: "LICENSE-MIT", text: mit }],
      },
      { name: "c", version: "1.0.0", license: "ISC", kind: "npm", files: [] },
    ]);

    expect(Object.values(texts)).toEqual([mit]);
    const [id] = Object.keys(texts);
    expect(packages).toEqual([
      {
        name: "a",
        version: "2.0.0",
        license: "MIT",
        kind: "crate",
        notices: [{ file: "LICENSE-MIT", text: id }],
      },
      {
        name: "b",
        version: "1.0.0",
        license: "MIT",
        kind: "npm",
        notices: [{ file: "LICENSE", text: id }],
      },
      { name: "c", version: "1.0.0", license: "ISC", kind: "npm", notices: [] },
    ]);
  });
});
