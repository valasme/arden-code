// Tests the installer that `pnpm --filter @arden/desktop exec tauri build` makes. They install it
// silently into a folder of their own, look at what it did to the user's PATH, and uninstall it
// again. The PATH, and the installer's record of the entry it added, are put back exactly as they
// were, also when they did not exist, after the uninstaller has really ended, whatever happens. The
// CI runner is a profile of its own that is thrown away; on a developer's computer these tests
// change the real user PATH while they run.
//
//   pnpm --filter @arden/desktop test:e2e:installer

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const bundle = path.join(repoRoot, "target", "release", "bundle", "nsis");

/**
 * The installer under test: the one ARDEN_E2E_INSTALLER names, or the only one tauri build left in
 * its folder. Builds of several versions there would leave it to chance which one is tested.
 */
function installerPath(): string {
  const named = process.env["ARDEN_E2E_INSTALLER"];
  if (named) return path.resolve(named);
  const names = existsSync(bundle)
    ? readdirSync(bundle).filter((file) => file.endsWith("-setup.exe"))
    : [];
  const [only, ...others] = names;
  if (only === undefined) throw new Error(`No installer in ${bundle}. Build it with tauri build.`);
  if (others.length > 0) {
    throw new Error(
      `More than one installer in ${bundle} (${names.join(", ")}). Name one with ARDEN_E2E_INSTALLER.`,
    );
  }
  return path.join(bundle, only);
}

/** A value under HKEY_CURRENT_USER, as it is stored: its kind and its exact text. */
type Stored = { kind: "String" | "ExpandString"; value: string };
type Place = { key: string; name: string };

const PATH: Place = { key: "Environment", name: "Path" };
/** Where the installer records the entry it added (crates/arden-cli/src/path_env.rs). */
const RECORD: Place = {
  key: String.raw`Software\valasme\Arden Code`,
  name: "TerminalCommandPathEntry",
};

/** Runs PowerShell with values handed over in the environment, so nothing needs quoting. */
function powershell(script: string, env: Record<string, string>): string {
  const result = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  if (result.status !== 0) throw new Error(`PowerShell failed: ${result.stderr}`);
  return result.stdout.trim();
}

/** Reads a value without expanding its variables; nothing when it does not exist. */
function read(place: Place): Stored | undefined {
  const out = powershell(
    `$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($env:KEY)
     if ($null -eq $k) { exit 0 }
     $v = $k.GetValue($env:NAME, $null, 'DoNotExpandEnvironmentNames')
     if ($null -eq $v) { exit 0 }
     $k.GetValueKind($env:NAME).ToString() + '|' + [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($v))`,
    { KEY: place.key, NAME: place.name },
  );
  if (!out) return undefined;
  const [kind, encoded] = out.split("|");
  return {
    kind: kind === "String" ? "String" : "ExpandString",
    value: Buffer.from(encoded ?? "", "base64").toString("utf16le"),
  };
}

/** Puts a value back exactly as it was, or removes it when it did not exist. */
function write(place: Place, stored: Stored | undefined) {
  powershell(
    `$k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($env:KEY)
     if ($env:KIND -eq '') { $k.DeleteValue($env:NAME, $false); exit 0 }
     $v = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($env:VALUE))
     $k.SetValue($env:NAME, $v, [Microsoft.Win32.RegistryValueKind]$env:KIND)`,
    {
      KEY: place.key,
      NAME: place.name,
      KIND: stored?.kind ?? "",
      VALUE: Buffer.from(stored?.value ?? "", "utf16le").toString("base64"),
    },
  );
}

const userPath = () => read(PATH);
const folders = (list: string) => list.split(";").map((entry) => entry.trim().toLowerCase());
const withoutEmpty = (list: string | undefined) => folders(list ?? "").filter(Boolean);

/** Waits for the uninstaller, which hands over to a copy of itself and returns at once. */
async function untilGone(folder: string) {
  await expect.poll(() => existsSync(folder), { timeout: 60_000 }).toBe(false);
}

test.describe.configure({ mode: "serial" });

test.describe("the installer", () => {
  let before: Stored | undefined;
  let recordBefore: Stored | undefined;
  /** The temporary folder a test installs into, removed with all it holds afterwards. */
  let scratch: string | undefined;
  let installed: string | undefined;

  test.beforeAll(() => {
    before = userPath();
    recordBefore = read(RECORD);
  });

  test.afterEach(async () => {
    try {
      // Also after an install that failed half way: its uninstaller is run, and waited for.
      if (installed && existsSync(path.join(installed, "uninstall.exe"))) {
        spawnSync(path.join(installed, "uninstall.exe"), ["/S"]);
        await untilGone(installed);
      }
    } finally {
      installed = undefined;
      write(PATH, before);
      write(RECORD, recordBefore);
      if (scratch) rmSync(scratch, { recursive: true, force: true });
      scratch = undefined;
    }
  });

  /** A folder to install into that does not exist yet. */
  function newFolder(): string {
    scratch = mkdtempSync(path.join(tmpdir(), "arden-e2e-install-"));
    return path.join(scratch, "app");
  }

  function install(folder: string, ...extra: string[]): string {
    installed = folder;
    // The installer needs no administrator: this runs as the ordinary user.
    const result = spawnSync(installerPath(), ["/S", ...extra, `/D=${folder}`], {
      timeout: 120_000,
    });
    expect(result.status, "the installer ends well").toBe(0);
    return folder;
  }

  test("installs per user, with the terminal command, and puts it on the PATH", async () => {
    const folder = install(newFolder());
    const bin = path.join(folder, "bin");

    expect(existsSync(path.join(folder, "arden-code.exe"))).toBe(true);
    expect(existsSync(path.join(bin, "arden-code.exe"))).toBe(true);
    const after = userPath();
    expect(folders(after?.value ?? "")).toContain(bin.toLowerCase());
    // What was there is still there, and the kind of value has not changed.
    expect(after?.kind).toBe(before?.kind ?? "ExpandString");
    for (const entry of withoutEmpty(before?.value)) {
      expect(folders(after?.value ?? "")).toContain(entry);
    }
    // The entry it added is recorded, spelled as it was added.
    expect(read(RECORD)?.value).toBe(bin);

    // The command prints its version and help in the terminal.
    const command = path.join(bin, "arden-code.exe");
    const version = spawnSync(command, ["--version"], { encoding: "utf8" });
    expect(version.stdout).toMatch(/^arden-code \d+\.\d+\.\d+/u);
    expect(spawnSync(command, ["--help"], { encoding: "utf8" }).stdout).toContain("USAGE");
    const missing = spawnSync(command, [path.join(folder, "no-such-folder")], { encoding: "utf8" });
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("does not exist");
  });

  test("uninstalls, takes the command off the PATH, and leaves the PATH as it was", async () => {
    const folder = install(newFolder());
    expect(folders(userPath()?.value ?? "")).toContain(path.join(folder, "bin").toLowerCase());

    spawnSync(path.join(folder, "uninstall.exe"), ["/S"]);
    await untilGone(folder);
    installed = undefined;

    // The same folders in the same order. A semicolon at the end of the list means nothing, and the
    // installer does not put one back when the list had one.
    expect(withoutEmpty(userPath()?.value)).toEqual(withoutEmpty(before?.value));
    if (before) expect(userPath()?.kind).toBe(before.kind);
    expect(read(RECORD)).toBeUndefined();
  });

  test("leaves a folder the person had on the PATH already when it uninstalls", async () => {
    const folder = newFolder();
    const bin = path.join(folder, "bin");
    const theirs = before?.value ? `${before.value.replace(/;+$/u, "")};${bin}` : bin;
    write(PATH, { kind: before?.kind ?? "ExpandString", value: theirs });

    install(folder);
    expect(userPath()?.value, "it is on the PATH already").toBe(theirs);
    expect(read(RECORD), "nothing was added, so nothing new is recorded").toEqual(recordBefore);

    spawnSync(path.join(folder, "uninstall.exe"), ["/S"]);
    await untilGone(folder);
    installed = undefined;

    expect(userPath()?.value).toBe(theirs);
  });

  test("leaves the PATH alone when it is asked to with /NOPATH", () => {
    const folder = install(newFolder(), "/NOPATH");

    expect(existsSync(path.join(folder, "bin", "arden-code.exe"))).toBe(true);
    expect(userPath()?.value).toBe(before?.value);
    expect(read(RECORD)).toEqual(recordBefore);
  });
});
