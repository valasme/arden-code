import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  buildLatestJson,
  checkSignedWith,
  joinPlatforms,
  list,
  minisignKeyId,
  parseArguments,
  platformsOf,
  verifyArtifact,
  type Manifest,
} from "../../../../scripts/latest-json";

// A file signed with the Tauri signer and a throwaway key, and that key's public half, as
// `tauri signer generate` and `tauri signer sign` wrote them. other.pub is another throwaway key.
const fixture = (name: string) => new URL(`fixtures/${name}`, import.meta.url);
const signedFile = readFileSync(fixture("artifact.bin"));
const signedFileSignature = readFileSync(fixture("artifact.bin.sig"), "utf8");
const trustedKey = readFileSync(fixture("trusted.pub"), "utf8");
const otherKey = readFileSync(fixture("other.pub"), "utf8");

const manifest: Manifest = {
  version: "1.2.3",
  notes: "What is new",
  publishedAt: "2026-09-30T12:00:00Z",
  platforms: {
    "windows-x86_64": {
      url: "https://github.com/valasme/arden-code/releases/download/v1.2.3/Arden.Code_1.2.3_x64-setup.exe",
      signature: "  dW50cnVzdGVk...  \n",
    },
  },
};

describe("The update manifest", () => {
  it("has the shape the updater reads, and nothing more", () => {
    const text = buildLatestJson(manifest);

    expect(text.endsWith("\n")).toBe(true);
    expect(JSON.parse(text)).toEqual({
      version: "1.2.3",
      notes: "What is new",
      pub_date: "2026-09-30T12:00:00.000Z",
      platforms: {
        "windows-x86_64": {
          signature: "dW50cnVzdGVk...",
          url: "https://github.com/valasme/arden-code/releases/download/v1.2.3/Arden.Code_1.2.3_x64-setup.exe",
        },
      },
    });
  });

  it.each([
    "1.2",
    "v1.2.3",
    "one",
    "",
    "1.2.3.4",
    "01.2.3",
    "1.02.3",
    "1.2.03",
    "1.2.3-",
    "1.2.3-01",
    "1.2.3-beta..1",
    "1.2.3+",
    "1.2.3+build..5",
  ])("refuses %j as a version", (version) => {
    expect(() => buildLatestJson({ ...manifest, version })).toThrow(/not a version/u);
  });

  it.each(["1.2.3-beta.1", "1.2.3-0", "1.2.3-rc.1+build.5", "10.20.30+sha.0a1b2c"])(
    "accepts the SemVer version %j",
    (version) => {
      expect(() => buildLatestJson({ ...manifest, version })).not.toThrow();
    },
  );

  it.each(["https://", "https:///setup.exe", "https://exa mple.com/setup.exe", "setup.exe"])(
    "refuses %j as a download address",
    (url) => {
      const platforms = { "windows-x86_64": { url, signature: "sig" } };

      expect(() => buildLatestJson({ ...manifest, platforms })).toThrow(/not an https address/u);
    },
  );

  it("refuses an address that is not https, since the download must be private and untampered", () => {
    const platforms = {
      "windows-x86_64": { url: "http://example.com/setup.exe", signature: "sig" },
    };

    expect(() => buildLatestJson({ ...manifest, platforms })).toThrow(/not an https address/u);
  });

  it("refuses an empty signature, and a manifest with no platform or an unknown one", () => {
    const url = "https://example.com/setup.exe";

    expect(() =>
      buildLatestJson({ ...manifest, platforms: { "windows-x86_64": { url, signature: " \n" } } }),
    ).toThrow(/empty/u);
    expect(() => buildLatestJson({ ...manifest, platforms: {} })).toThrow(/no platform/u);
    expect(() =>
      buildLatestJson({ ...manifest, platforms: { "amiga-m68k": { url, signature: "sig" } } }),
    ).toThrow(/not a platform/u);
  });

  it("refuses a time that is not a time", () => {
    expect(() => buildLatestJson({ ...manifest, publishedAt: "yesterday-ish" })).toThrow(
      /not a time/u,
    );
  });

  it("reads --name value pairs from the command line, and refuses anything else", () => {
    const known = ["version", "url"];

    expect(parseArguments(["--version", "1.0.0", "--url", "https://x"], known)).toEqual({
      version: "1.0.0",
      url: "https://x",
    });
    expect(() => parseArguments(["version", "1.0.0"], known)).toThrow(/expected/u);
    expect(() => parseArguments(["--version"], known)).toThrow(/expected/u);
    expect(() => parseArguments(["--signature", "1.0.0"], known)).toThrow(/unknown.*--signature/u);
    expect(() => parseArguments(["--version", "1.0.0", "--version", "1.0.1"], known)).toThrow(
      /--version is given twice/u,
    );
  });
});

/**
 * A key or signature as Tauri writes it: base64 of minisign's text, whose second line is base64 of
 * the algorithm (2 bytes), the key id (8 bytes, little-endian) and the key or signature itself.
 */
function minisign(comment: string, algorithm: string, keyId: string, rest: number): string {
  const id = Buffer.from(keyId, "hex").toReversed();
  const payload = Buffer.concat([Buffer.from(algorithm), id, Buffer.alloc(rest, 7)]);
  return Buffer.from(`untrusted comment: ${comment}\n${payload.toString("base64")}\n`).toString(
    "base64",
  );
}

const publicKey = (keyId: string) => minisign(`minisign public key: ${keyId}`, "Ed", keyId, 32);
const signature = (keyId: string) => minisign("signature from tauri secret key", "ED", keyId, 64);

describe("The key an installer was signed with", () => {
  it("is read from a public key and from a signature, as minisign names it", () => {
    expect(minisignKeyId(publicKey("2DC1D186A8270EF5"))).toBe("2DC1D186A8270EF5");
    expect(minisignKeyId(signature("2DC1D186A8270EF5"))).toBe("2DC1D186A8270EF5");
  });

  it("must be the key the app trusts, or every installed copy would refuse the update", () => {
    expect(() => {
      checkSignedWith(signature("2DC1D186A8270EF5"), publicKey("2DC1D186A8270EF5"));
    }).not.toThrow();
    expect(() => {
      checkSignedWith(signature("050BF62F82230125"), publicKey("2DC1D186A8270EF5"));
    }).toThrow(/signed with key 050BF62F82230125, but the app trusts key 2DC1D186A8270EF5/u);
  });

  it("refuses text that is not a key or a signature", () => {
    expect(() => minisignKeyId("not base64 of anything")).toThrow(/not a minisign/u);
    expect(() => minisignKeyId("")).toThrow(/not a minisign/u);
  });
});

describe("One manifest for Windows and Linux", () => {
  const linux = buildLatestJson({
    ...manifest,
    platforms: {
      "linux-x86_64-appimage": { url: "https://example.com/a.AppImage", signature: "sig-a" },
      "linux-x86_64": { url: "https://example.com/a.AppImage", signature: "sig-a" },
      "linux-x86_64-deb": { url: "https://example.com/a.deb", signature: "sig-d" },
    },
  });

  it("reads the platforms another build listed, for the same version", () => {
    expect(Object.keys(platformsOf(linux, "1.2.3"))).toEqual([
      "linux-x86_64-appimage",
      "linux-x86_64",
      "linux-x86_64-deb",
    ]);
    expect(platformsOf(linux, "1.2.3")["linux-x86_64-deb"]).toEqual({
      url: "https://example.com/a.deb",
      signature: "sig-d",
    });
  });

  it("refuses a manifest made for another version", () => {
    expect(() => platformsOf(linux, "1.2.4")).toThrow(/version 1.2.3/u);
  });

  it("joins them to Windows' entry, and refuses a platform listed twice", () => {
    const joined = joinPlatforms(manifest.platforms, platformsOf(linux, "1.2.3"));

    expect(Object.keys(joined)).toEqual([
      "windows-x86_64",
      "linux-x86_64-appimage",
      "linux-x86_64",
      "linux-x86_64-deb",
    ]);
    expect(() =>
      joinPlatforms(joined, { "windows-x86_64": manifest.platforms["windows-x86_64"]! }),
    ).toThrow(/twice/u);
  });

  it("reads a comma-separated list, as --platform and --merge take", () => {
    expect(list("linux-x86_64-appimage, linux-x86_64,")).toEqual([
      "linux-x86_64-appimage",
      "linux-x86_64",
    ]);
    expect(list(undefined)).toEqual([]);
  });
});

describe("The signature of the final installer", () => {
  it("is checked over the installer's bytes, against the key the app trusts", () => {
    expect(() => {
      verifyArtifact(signedFile, signedFileSignature, trustedKey);
    }).not.toThrow();
  });

  it("refuses an installer whose bytes changed after it was signed", () => {
    const changed = Buffer.concat([signedFile, Buffer.from("signed again by Windows")]);

    expect(() => {
      verifyArtifact(changed, signedFileSignature, trustedKey);
    }).toThrow(/does not match the file/u);
  });

  it("refuses a signature made with another key, and names both keys", () => {
    expect(() => {
      verifyArtifact(signedFile, signedFileSignature, otherKey);
    }).toThrow(/signed with key 9F32B5871C41D463, but the app trusts key/u);
  });

  it("refuses a signature whose trusted comment was changed", () => {
    const text = Buffer.from(signedFileSignature, "base64").toString("utf8");
    const changed = Buffer.from(text.replace("file:artifact.bin", "file:other.bin")).toString(
      "base64",
    );

    expect(() => {
      verifyArtifact(signedFile, changed, trustedKey);
    }).toThrow(/trusted comment/u);
  });
});

// Each test starts Node on the script, which on a busy Windows runner can take longer than the
// usual five seconds.
describe("Making latest.json from the command line", { timeout: 60_000 }, () => {
  const script = fileURLToPath(new URL("../../../../scripts/latest-json.ts", import.meta.url));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  const base = [
    "--version",
    "1.2.3",
    "--url",
    "https://example.com/artifact.bin",
    "--signature-file",
    fileURLToPath(fixture("artifact.bin.sig")),
    "--artifact",
    fileURLToPath(fixture("artifact.bin")),
    "--trusted-key",
    trustedKey,
    "--published-at",
    "2026-09-30T12:00:00Z",
  ];

  it("lists an installer whose signature it checked", () => {
    const result = run(...base);

    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(Object.keys(JSON.parse(result.stdout).platforms)).toEqual(["windows-x86_64"]);
  });

  it("refuses to list an installer it was not given to check", () => {
    const result = run(...base.slice(0, 6), ...base.slice(8));

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/--artifact is missing/u);
  });

  it("refuses a signature that does not match the installer", () => {
    const result = run(
      ...base.slice(0, 7),
      fileURLToPath(fixture("trusted.pub")),
      ...base.slice(8),
    );

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/does not match the file/u);
  });

  it("with --complete, refuses a manifest that does not list every platform of a release", () => {
    const result = run(...base, "--complete");

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(
      /lists windows-x86_64, but a release lists windows-x86_64, linux-x86_64-appimage, linux-x86_64, linux-x86_64-deb, linux-x86_64-rpm/u,
    );
  });

  it("refuses a platform named twice", () => {
    const result = run(...base, "--platform", "linux-x86_64,linux-x86_64");

    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/linux-x86_64 is listed twice/u);
  });
});
