import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { build } from "vite";

import { entryChunkBudget } from "./entryChunkBudget";

/** Builds a page whose only script is `size` bytes of code, with a budget for its entry chunk. */
async function buildPage(size: number, budget: number) {
  const root = await mkdtemp(join(tmpdir(), "arden-budget-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "index.html"), '<script type="module" src="./main.js"></script>');
  await writeFile(join(root, "main.js"), `console.log(${JSON.stringify("a".repeat(size))});`);
  return build({
    root,
    configFile: false,
    logLevel: "silent",
    build: { write: false },
    plugins: [entryChunkBudget(budget)],
  });
}

describe("The budget of the page's entry chunk", () => {
  it("lets a build through when the chunk the page starts with fits", async () => {
    await expect(buildPage(1_000, 10_000)).resolves.toBeDefined();
  });

  it("fails a build whose entry chunk is over it, and says by how much", async () => {
    await expect(buildPage(20_000, 10_000)).rejects.toThrow(
      /entry chunk assets\/index-[\w-]+\.js is 2\d kB, over its budget of 10 kB/u,
    );
  });
});
