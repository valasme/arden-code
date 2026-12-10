// Makes the update manifest (latest.json) that the app looks for, from the installer's signature.
//
//   node scripts/latest-json.ts --version 1.2.3 --url https://.../setup.exe
//     --artifact setup.exe --signature-file setup.exe.sig
//     --trusted-key <plugins.updater.pubkey from tauri.conf.json>
//     [--platform windows-x86_64[,another-name]] [--merge other-latest.json[,another.json]]
//     [--notes text] [--published-at time] [--complete]
//
// It checks the signature over the final bytes of the installer (--artifact) against the key the app
// trusts, as the updater will, and refuses to list an installer that check would fail: one changed
// after it was signed, or signed with another key. --platform names the platforms the file is for
// (several names may share one file, as the AppImage is also what a Linux copy installed some other
// way finds). --merge adds the platforms of manifests that other builds made, and checked, for the same
// version, so one latest.json lists Windows and Linux (ADR 0062). --complete refuses a manifest that
// does not list exactly the platforms of a release.
//
// The manifest itself is not signed. It holds only what the updater needs: the version, when it was
// published, notes, and for each platform where to download the installer and the installer's
// signature. The app checks that signature over the downloaded bytes against its own key before it
// installs anything, so this file cannot make the app install anything that was not signed with the
// private key; it can only point at an older or missing file.

import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";

export interface PlatformEntry {
  /** Where the installer can be downloaded. */
  url: string;
  /** The contents of the `.sig` file the Tauri signer made for the installer. */
  signature: string;
}

export interface Manifest {
  version: string;
  notes: string;
  /** When the release was published, as an RFC 3339 time. */
  publishedAt: string;
  /** Keyed like `windows-x86_64`. */
  platforms: Record<string, PlatformEntry>;
}

// SemVer 2.0.0: numbers without leading zeros, and dot-separated identifiers that are never empty; a
// numeric pre-release identifier has no leading zero either.
const number = "(?:0|[1-9]\\d*)";
const preRelease = `(?:${number}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
const build = "[0-9A-Za-z-]+";
const semver = new RegExp(
  `^${number}\\.${number}\\.${number}(?:-${preRelease}(?:\\.${preRelease})*)?(?:\\+${build}(?:\\.${build})*)?$`,
  "u",
);
const platformName = /^(?:windows|linux|darwin)-(?:x86_64|aarch64|i686|armv7)(?:-[a-z]+)?$/u;

/**
 * Whether `url` is an https address with a host, as a download must be. A URL parser would read
 * `https:///setup.exe` as the host `setup.exe`, so the host must also follow `https://` as written.
 */
function isHttpsAddress(url: string): boolean {
  if (!/^https:\/\/[^/]/u.test(url) || !URL.canParse(url)) return false;
  const parsed = new URL(url);
  return parsed.protocol === "https:" && parsed.hostname !== "";
}

/** The manifest as the text of `latest.json`. Refuses anything the updater could not use safely. */
export function buildLatestJson(manifest: Manifest): string {
  if (!semver.test(manifest.version)) throw new Error(`"${manifest.version}" is not a version`);
  if (Number.isNaN(Date.parse(manifest.publishedAt))) {
    throw new Error(`"${manifest.publishedAt}" is not a time`);
  }
  const entries = Object.entries(manifest.platforms);
  if (entries.length === 0) throw new Error("the manifest lists no platform");
  for (const [name, entry] of entries) {
    if (!platformName.test(name)) throw new Error(`"${name}" is not a platform`);
    if (!isHttpsAddress(entry.url)) {
      throw new Error(`the address for ${name} is not an https address: "${entry.url}"`);
    }
    if (entry.signature.trim() === "") throw new Error(`the signature for ${name} is empty`);
  }
  return `${JSON.stringify(
    {
      version: manifest.version,
      notes: manifest.notes,
      pub_date: new Date(manifest.publishedAt).toISOString(),
      platforms: Object.fromEntries(
        entries.map(([name, entry]) => [
          name,
          { signature: entry.signature.trim(), url: entry.url },
        ]),
      ),
    },
    null,
    2,
  )}\n`;
}

/**
 * The id of the key in a Tauri public key or signature, as minisign writes it (`2DC1D186A8270EF5`).
 * Both are base64 of minisign's text, whose second line is base64 of the algorithm (2 bytes), the key
 * id (8 bytes, little-endian) and the key or signature itself.
 */
export function minisignKeyId(value: string): string {
  const line = Buffer.from(value.trim(), "base64").toString("utf8").split("\n")[1]?.trim() ?? "";
  const bytes = Buffer.from(line, "base64");
  if (bytes.length < 10) throw new Error("this is not a minisign key or signature");
  return Buffer.from(bytes.subarray(2, 10).toReversed()).toString("hex").toUpperCase();
}

/**
 * Refuses a signature made with any key but the one the app trusts (`plugins.updater.pubkey` in
 * `tauri.conf.json`): every installed copy would refuse that update.
 */
export function checkSignedWith(signature: string, trustedKey: string): void {
  const signedWith = minisignKeyId(signature);
  const trusted = minisignKeyId(trustedKey);
  if (signedWith !== trusted) {
    throw new Error(
      `the installer was signed with key ${signedWith}, but the app trusts key ${trusted}: the TAURI_SIGNING_PRIVATE_KEY secret is not the key in tauri.conf.json`,
    );
  }
}

/** The lines of a key or signature as Tauri writes it: base64 of minisign's text. */
function minisignLines(value: string): string[] {
  return Buffer.from(value.trim(), "base64").toString("utf8").split("\n");
}

/**
 * Checks `signature` (the contents of a `.sig` file) over the bytes of the file it was made for,
 * against the key the app trusts, as minisign and the app's updater do: the signature over the file
 * (prehashed with BLAKE2b-512, minisign's "ED", which is what Tauri writes), and the global signature
 * over that signature and its trusted comment.
 */
export function verifyArtifact(artifact: Uint8Array, signature: string, trustedKey: string): void {
  checkSignedWith(signature, trustedKey);
  const [, signatureLine = "", commentLine = "", globalLine = ""] = minisignLines(signature);
  const signed = Buffer.from(signatureLine.trim(), "base64");
  const algorithm = signed.subarray(0, 2).toString("latin1");
  const fileSignature = signed.subarray(10, 74);
  const key = Buffer.from(minisignLines(trustedKey)[1]?.trim() ?? "", "base64").subarray(10, 42);
  if (key.length !== 32 || fileSignature.length !== 64) {
    throw new Error("this is not a minisign key or signature");
  }
  const publicKey = createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: key.toString("base64url") },
    format: "jwk",
  });
  let message: Uint8Array;
  if (algorithm === "ED") message = createHash("blake2b512").update(artifact).digest();
  else if (algorithm === "Ed") message = artifact;
  else throw new Error(`"${algorithm}" is not a minisign signature algorithm`);
  if (!verify(null, message, publicKey, fileSignature)) {
    throw new Error("the signature does not match the file: it was changed after it was signed");
  }
  const prefix = "trusted comment: ";
  if (!commentLine.startsWith(prefix)) throw new Error("the signature has no trusted comment");
  const comment = Buffer.from(commentLine.slice(prefix.length), "utf8");
  const globalSignature = Buffer.from(globalLine.trim(), "base64");
  if (!verify(null, Buffer.concat([fileSignature, comment]), publicKey, globalSignature)) {
    throw new Error("the signature's trusted comment was changed after it was signed");
  }
}

/** The platforms a `latest.json` lists, refusing one made for another version. */
export function platformsOf(latestJson: string, version: string): Record<string, PlatformEntry> {
  const parsed: unknown = JSON.parse(latestJson);
  if (typeof parsed !== "object" || parsed === null) throw new Error("not an update manifest");
  const listed: unknown = Reflect.get(parsed, "version");
  if (listed !== version) {
    throw new Error(`a manifest for version ${String(listed)} cannot join one for ${version}`);
  }
  const platforms: unknown = Reflect.get(parsed, "platforms");
  if (typeof platforms !== "object" || platforms === null) throw new Error("it lists no platform");
  return Object.fromEntries(
    Object.entries(platforms).map(([name, entry]: [string, unknown]) => {
      const url: unknown = typeof entry === "object" && entry ? Reflect.get(entry, "url") : null;
      const signature: unknown =
        typeof entry === "object" && entry ? Reflect.get(entry, "signature") : null;
      if (typeof url !== "string" || typeof signature !== "string") {
        throw new Error(`the entry for ${name} is not an address and a signature`);
      }
      return [name, { url, signature }];
    }),
  );
}

/** Adds `more` platforms to `platforms`, refusing a platform listed twice. */
export function joinPlatforms(
  platforms: Record<string, PlatformEntry>,
  more: Record<string, PlatformEntry>,
): Record<string, PlatformEntry> {
  for (const name of Object.keys(more)) {
    if (name in platforms) throw new Error(`${name} is listed twice`);
  }
  return { ...platforms, ...more };
}

/** A comma-separated list of platform names, refusing one named twice. */
function platformList(value: string | undefined): string[] {
  const names = list(value);
  for (const [index, name] of names.entries()) {
    if (names.indexOf(name) !== index) throw new Error(`${name} is listed twice`);
  }
  return names;
}

/** A comma-separated list, without empty items. */
export function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

/**
 * The value after each `--name` in a list of arguments, and `"true"` for each of `flags`, which take
 * no value. Refuses a name that is not `known` or a flag, or one given twice.
 */
export function parseArguments(
  argv: readonly string[],
  known: readonly string[],
  flags: readonly string[] = [],
): Record<string, string> {
  const values: Record<string, string> = {};
  let index = 0;
  while (index < argv.length) {
    const name = argv[index] ?? "";
    const key = name.slice(2);
    const isFlag = name.startsWith("--") && flags.includes(key);
    const value = isFlag ? "true" : argv[index + 1];
    if (!name.startsWith("--") || value === undefined) {
      throw new Error(`expected --name value pairs, got "${name}"`);
    }
    if (!isFlag && !known.includes(key)) throw new Error(`unknown argument ${name}`);
    if (key in values) throw new Error(`${name} is given twice`);
    values[key] = value;
    index += isFlag ? 1 : 2;
  }
  return values;
}

/** Every platform a release's latest.json lists, in order (ADR 0062). */
export const releasePlatforms = [
  "windows-x86_64",
  "linux-x86_64-appimage",
  "linux-x86_64",
  "linux-x86_64-deb",
  "linux-x86_64-rpm",
];

/** Refuses `platforms` unless they are exactly a release's platforms. */
function checkComplete(platforms: Record<string, PlatformEntry>): void {
  const listed = Object.keys(platforms);
  const same =
    listed.length === releasePlatforms.length &&
    releasePlatforms.every((name) => listed.includes(name));
  if (!same) {
    throw new Error(
      `the manifest lists ${listed.join(", ")}, but a release lists ${releasePlatforms.join(", ")}`,
    );
  }
}

const knownArguments = [
  "version",
  "url",
  "artifact",
  "signature-file",
  "trusted-key",
  "platform",
  "merge",
  "notes",
  "published-at",
];

function main() {
  const options = parseArguments(process.argv.slice(2), knownArguments, ["complete"]);
  const need = (name: string): string => {
    const value = options[name];
    if (value === undefined) throw new Error(`--${name} is missing`);
    return value;
  };
  const version = need("version");
  const signature = readFileSync(need("signature-file"), "utf8");
  const trustedKey = need("trusted-key");
  verifyArtifact(readFileSync(need("artifact")), signature, trustedKey);
  const names = platformList(options["platform"]);
  let platforms: Record<string, PlatformEntry> = Object.fromEntries(
    (names.length > 0 ? names : ["windows-x86_64"]).map((name) => [
      name,
      { url: need("url"), signature },
    ]),
  );
  for (const file of list(options["merge"])) {
    const more = platformsOf(readFileSync(file, "utf8"), version);
    for (const entry of Object.values(more)) checkSignedWith(entry.signature, trustedKey);
    platforms = joinPlatforms(platforms, more);
  }
  if (options["complete"] !== undefined) checkComplete(platforms);
  process.stdout.write(
    buildLatestJson({
      version,
      notes: options["notes"] ?? "",
      publishedAt: options["published-at"] ?? new Date().toISOString(),
      platforms,
    }),
  );
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    process.stderr.write(
      `latest-json: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  }
}
