// The pre-commit hook (lefthook.yml) checks what is staged and changes nothing. A hook that rewrote
// files and staged them again would stage a file's unstaged work with it, and a formatter and a
// linter running side by side on the same files would race.

import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";

const hooks = z
  .object({
    "pre-commit": z.object({
      commands: z.record(
        z.string(),
        z.object({ run: z.string(), stage_fixed: z.boolean().optional() }),
      ),
    }),
  })
  .parse(parse(readFileSync(new URL("../../../../lefthook.yml", import.meta.url), "utf8")));

const commands = Object.entries(hooks["pre-commit"].commands);

describe("The pre-commit hook", () => {
  it.each(commands)("%s stages nothing", (_name, command) => {
    expect(command.stage_fixed).not.toBe(true);
  });

  it.each(["format", "rustfmt"])("%s only checks the formatting", (name) => {
    expect(hooks["pre-commit"].commands[name]?.run).toContain("--check");
  });
});
