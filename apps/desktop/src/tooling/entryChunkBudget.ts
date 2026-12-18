import type { Plugin } from "vite";

/** Sizes as the budget is written: in kilobytes of 1,000 bytes, which is what Vite reports. */
const kilobytes = (bytes: number) => `${Math.round(bytes / 1000)} kB`;

/**
 * Fails a build whose entry chunk, the script the page starts with, is over `budget` bytes of
 * minified code (F-204, ADR 0104). The other chunks load when a page or a grammar is first used, and
 * have no budget.
 */
export function entryChunkBudget(budget: number): Plugin {
  return {
    name: "arden:entry-chunk-budget",
    apply: "build",
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk" || !chunk.isEntry) continue;
        const size = Buffer.byteLength(chunk.code);
        if (size > budget) {
          this.error(
            `The entry chunk ${chunk.fileName} is ${kilobytes(size)}, over its budget of ${kilobytes(budget)}. ` +
              "Load what the first window does not need with import(), or raise the budget in a new ADR.",
          );
        }
      }
    },
  };
}
