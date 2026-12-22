import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { parseAllDocuments } from "yaml";
import { z } from "zod";

const lockfile = fileURLToPath(new URL("../../../../pnpm-lock.yaml", import.meta.url));
const lockSchema = z.object({ packages: z.record(z.string(), z.unknown()) });

/** Every package a lockfile installs, ours and what they bring along, without its version. */
function packagesIn(text: string) {
  // pnpm writes two documents: what pnpm itself needs, then the project's packages.
  const keys = parseAllDocuments(text).flatMap((document) =>
    Object.keys(lockSchema.parse(document.toJS()).packages),
  );
  return [...new Set(keys.map((key) => key.slice(0, key.lastIndexOf("@"))))];
}

/** The packages of the component library the app has left (ADR 0108), and the palette built on it. */
const left = (names: string[]) =>
  names.filter((name) => /^(?:@radix-ui\/.+|radix-ui|cmdk)$/u.test(name));

describe("The component library under the app (#405)", () => {
  it("is Base UI alone: no package brings Radix or cmdk back in", () => {
    const names = packagesIn(readFileSync(lockfile, "utf8"));

    expect(names).toContain("@base-ui/react");
    // `pnpm why <package>` says what brings one in.
    expect(left(names)).toEqual([]);
  });

  it("is checked in what other packages bring along too, whatever the version", () => {
    const names = packagesIn(
      [
        "---",
        "packages:",
        "  pnpm@12.6.0: {}",
        "---",
        "packages:",
        "  '@base-ui/react@1.10.0': {}",
        "  '@radix-ui/react-dialog@1.1.23': {}",
        "  cmdk@1.1.1: {}",
        "  radix-ui@1.6.7: {}",
        "  radix-sort@2.0.0: {}",
      ].join("\n"),
    );

    expect(left(names)).toEqual(["@radix-ui/react-dialog", "cmdk", "radix-ui"]);
  });
});
