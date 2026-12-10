// scripts/linux-release.sh gathers the Linux packages of one version into release/ and lists them in
// release/latest-linux.json. It runs on Linux only, as the release does.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../../../scripts/linux-release.sh", import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`fixtures/${name}`, import.meta.url));
const trustedKey = readFileSync(fixture("trusted.pub"), "utf8");

const formats = {
  deb: (version: string) => `Arden Code_${version}_amd64.deb`,
  rpm: (version: string) => `Arden Code-${version}-1.x86_64.rpm`,
  appimage: (version: string) => `Arden Code_${version}_amd64.AppImage`,
};

describe.skipIf(process.platform === "win32")("Gathering the Linux packages of a release", () => {
  let work: string;

  beforeEach(() => {
    work = mkdtempSync(path.join(tmpdir(), "linux-release-"));
  });

  afterEach(() => {
    rmSync(work, { recursive: true, force: true });
  });

  /** Puts a signed file named `name` into the bundle folder of `format`, as `tauri build` does. */
  function built(format: string, name: string) {
    const folder = path.join(work, "bundle", format);
    mkdirSync(folder, { recursive: true });
    copyFileSync(fixture("artifact.bin"), path.join(folder, name));
    copyFileSync(fixture("artifact.bin.sig"), path.join(folder, `${name}.sig`));
  }

  function gather(version: string) {
    return spawnSync(
      "bash",
      [
        script,
        version,
        "https://github.com/valasme/arden-code/releases/download/v1.2.3",
        trustedKey,
      ],
      {
        cwd: work,
        encoding: "utf8",
        env: { ...process.env, ARDEN_BUNDLE_DIR: path.join(work, "bundle") },
      },
    );
  }

  it("takes each package of the version it releases, and leaves another build's behind", () => {
    for (const [format, name] of Object.entries(formats)) {
      built(format, name("1.2.2"));
      built(format, name("1.2.3"));
    }

    const result = gather("1.2.3");

    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(readdirSync(path.join(work, "release")).toSorted()).toEqual([
      "Arden Code-1.2.3-1.x86_64.rpm",
      "Arden Code-1.2.3-1.x86_64.rpm.sig",
      "Arden Code_1.2.3_amd64.AppImage",
      "Arden Code_1.2.3_amd64.AppImage.sig",
      "Arden Code_1.2.3_amd64.deb",
      "Arden Code_1.2.3_amd64.deb.sig",
      "latest-linux.json",
    ]);
    const manifest = JSON.parse(
      readFileSync(path.join(work, "release", "latest-linux.json"), "utf8"),
    );
    expect(manifest.version).toBe("1.2.3");
    expect(manifest.platforms["linux-x86_64-deb"].url).toBe(
      "https://github.com/valasme/arden-code/releases/download/v1.2.3/Arden%20Code_1.2.3_amd64.deb",
    );
  });

  it("refuses a format with no package of that version", () => {
    built("deb", formats.deb("1.2.3"));
    built("rpm", formats.rpm("1.2.2"));
    built("appimage", formats.appimage("1.2.3"));

    const result = gather("1.2.3");

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/expected exactly one .*1\.2\.3.* in .*rpm, found 0/u);
  });

  it("refuses a format with more than one package of that version", () => {
    for (const [format, name] of Object.entries(formats)) built(format, name("1.2.3"));
    built("deb", "Something Else_1.2.3_amd64.deb");

    const result = gather("1.2.3");

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/expected exactly one .*1\.2\.3.* in .*deb, found 2/u);
  });
});
