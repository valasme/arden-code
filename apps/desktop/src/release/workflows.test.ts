// The GitHub workflows that release the app and gate a merge. What GitHub does with them can only be
// seen on a real release; these tests hold the parts of their shape that the release depends on.

import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";

const stepSchema = z.object({
  name: z.string().optional(),
  uses: z.string().optional(),
  run: z.string().optional(),
  if: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
});

const jobSchema = z.object({
  name: z.string().optional(),
  needs: z.union([z.string(), z.array(z.string())]).optional(),
  if: z.string().optional(),
  uses: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
  secrets: z.string().optional(),
  permissions: z.record(z.string(), z.string()).optional(),
  steps: z.array(stepSchema).optional(),
});

const workflowSchema = z.object({
  on: z.record(z.string(), z.unknown()),
  permissions: z.record(z.string(), z.string()).optional(),
  jobs: z.record(z.string(), jobSchema),
});

type Workflow = z.infer<typeof workflowSchema>;
type Job = z.infer<typeof jobSchema>;
type Step = z.infer<typeof stepSchema>;

const workflowsDirectory = new URL("../../../../.github/workflows/", import.meta.url);

function workflow(file: string): Workflow {
  return workflowSchema.parse(parse(readFileSync(new URL(file, workflowsDirectory), "utf8")));
}

function text(file: string): string {
  return readFileSync(new URL(file, workflowsDirectory), "utf8");
}

function job(of: Workflow, id: string): Job {
  const found = of.jobs[id];
  if (found === undefined) throw new Error(`there is no job ${id}`);
  return found;
}

function steps(of: Job): Step[] {
  return of.steps ?? [];
}

describe("Releasing", () => {
  // A tag pushed with the workflow's own token starts no workflow, so the release workflow is called
  // directly from the run that made the release, with the tag it made.
  it("Release Please packages the exact tag it created", () => {
    const releasePlease = workflow("release-please.yml");
    const packaging = Object.entries(releasePlease.jobs).find(
      ([, candidate]) => candidate.uses === "./.github/workflows/release.yml",
    );

    expect(packaging).toBeDefined();
    const [, called] = packaging ?? ["", {}];
    expect(called.needs).toBe("release-please");
    expect(called.if).toContain("needs.release-please.outputs.release_created == 'true'");
    expect(called.with).toEqual({ tag: "${{ needs.release-please.outputs.tag_name }}" });
    expect(called.secrets).toBe("inherit");
    expect(called.permissions).toEqual({
      contents: "write",
      "id-token": "write",
      attestations: "write",
    });
    expect(job(releasePlease, "release-please").permissions).toMatchObject({
      contents: "write",
      "pull-requests": "write",
    });
  });

  it("the release workflow builds the tag it is given, and nothing else", () => {
    const release = workflow("release.yml");
    const call = z
      .object({ inputs: z.object({ tag: z.object({ required: z.boolean() }) }) })
      .parse(release.on["workflow_call"]);

    expect(call.inputs.tag.required).toBe(true);
    expect(text("release.yml")).not.toContain("github.ref_name");
    for (const id of Object.keys(release.jobs)) {
      const checkouts = steps(job(release, id)).filter((step) =>
        step.uses?.startsWith("actions/checkout@"),
      );
      expect(checkouts.length).toBeGreaterThan(0);
      for (const checkout of checkouts) expect(checkout.with?.["ref"]).toBe("${{ inputs.tag }}");
    }
  });

  // Commits pushed with the workflow's own token start no workflow either, so the required checks
  // would never run on the release pull request. Release Please starts them on its final head.
  it("the release pull request's final head gets the required checks", () => {
    const ci = workflow("ci.yml");
    expect(ci.on).toHaveProperty("workflow_dispatch");

    const releasePlease = job(workflow("release-please.yml"), "release-please");
    expect(releasePlease.permissions?.["actions"]).toBe("write");
    const all = steps(releasePlease);
    const lockfile = all.findIndex((step) => step.run?.includes("cargo update --workspace"));
    const dispatch = all.findIndex((step) => step.run?.includes("gh workflow run ci.yml"));
    expect(lockfile).toBeGreaterThanOrEqual(0);
    expect(dispatch).toBeGreaterThan(lockfile);
    expect(all[dispatch]?.if).toContain("steps.release.outputs.prs_created == 'true'");
    expect(all[dispatch]?.run).toContain("--ref");
  });
});

describe("Signing and checking what a release publishes", () => {
  // A signer that fails must stop the release before the update signature is made again over an
  // installer Windows would not trust, and the certificate must not stay on the runner either way.
  it("the Windows code signing step stops on a failed signature and always removes the certificate", () => {
    const release = job(workflow("release.yml"), "release");
    const signing = steps(release).find((step) => step.run?.includes("signtool"));

    expect(signing?.run).toMatch(/\$LASTEXITCODE -ne 0/u);
    expect(signing?.run).toMatch(/finally\s*\{[^}]*Remove-Item \$pfx/u);
    expect(signing?.run).toMatch(/Get-AuthenticodeSignature/u);
    expect(signing?.run).toMatch(/"Valid"/u);
    const resign = signing?.run?.indexOf("tauri signer sign") ?? -1;
    expect(resign).toBeGreaterThan(signing?.run?.indexOf("Get-AuthenticodeSignature") ?? -1);
  });

  // latest.json lists an installer only after its signature was checked over its final bytes.
  it.each(["release.yml", "release-trial.yml"])(
    "%s checks each installer's signature against the trusted key before listing it",
    (file) => {
      const calls = text(file)
        .split("\n")
        .filter((line) => line.includes("node scripts/latest-json.ts"));

      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) {
        expect(call).toContain("--artifact");
        expect(call).toContain("--trusted-key");
      }
    },
  );
});

describe("The release trial", () => {
  const trial = workflow("release-trial.yml");

  // A lockfile, toolchain or package manifest change can break packaging as surely as a change to
  // the packaging configuration itself.
  it.each([
    "Cargo.toml",
    "Cargo.lock",
    "package.json",
    "apps/desktop/package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "rust-toolchain.toml",
    ".node-version",
    "apps/desktop/src-tauri/tauri.conf.json",
    "apps/desktop/src-tauri/tauri.linux.conf.json",
    "apps/desktop/e2e/installer.spec.ts",
    "apps/desktop/playwright.installer.config.ts",
  ])("runs when %s changes", (file) => {
    const pullRequest = z.object({ paths: z.array(z.string()) }).parse(trial.on["pull_request"]);

    expect(pullRequest.paths).toContain(file);
  });

  it("makes the combined latest.json the way the release does, and requires every platform in it", () => {
    const releaseManifest = steps(job(workflow("release.yml"), "release")).find((step) =>
      step.run?.includes("--merge"),
    );
    const trialManifest = Object.values(trial.jobs)
      .flatMap(steps)
      .find((step) => step.run?.includes("--merge"));

    for (const run of [releaseManifest?.run, trialManifest?.run]) {
      expect(run).toContain("--merge linux-release/latest-linux.json");
      expect(run).toContain("--complete");
    }
  });

  // One key for every job, so the combined manifest can check every signature against it.
  it("signs every package with one key, whichever key that is", () => {
    const key = job(trial, "key");
    for (const id of ["trial", "linux"]) {
      expect(job(trial, id).needs).toContain("key");
    }
    expect(key.steps?.some((step) => step.run?.includes("tauri signer generate"))).toBe(true);
  });

  it("installs the .rpm on Fedora and runs the AppImage, as it installs the .deb", () => {
    const linux = steps(job(trial, "linux"))
      .map((step) => step.run ?? "")
      .join("\n");

    expect(linux).toContain("apt-get install -y ./release/*.deb");
    expect(linux).toMatch(/docker run [^\n]*fedora:\d+/u);
    expect(linux).toContain("dnf install -y /release/*.rpm");
    expect(linux).toContain("APPIMAGE_EXTRACT_AND_RUN=1 ./release/*.AppImage --version");
  });
});
