// Fails a pull request whose description has no Review section with both reviews ticked: the
// Standards review and the Spec review, run one after the other (CLAUDE.md). CI runs it on the
// description (.github/workflows/pr-review.yml), and branch protection then blocks the merge. The
// author writes the description and can edit it, so a pass is the author's attestation that both
// reviews ran, not proof that they did.
//
//   PR_BODY="..." node scripts/pr-review.ts

/** The two reviews, in the order they run. */
const reviews = ["Standards", "Spec"];

export type ReviewCheck = { ok: true } | { ok: false; reason: string };

/**
 * The text without the HTML comments GitHub hides. One pass can leave a new comment behind, as in
 * `<!<!-- -->--`, so it repeats until nothing changes. A comment never closed hides the rest.
 */
function withoutComments(text: string): string {
  let current = text;
  for (let previous = ""; previous !== current;) {
    previous = current;
    current = current.replace(/<!--[\s\S]*?-->/gu, "");
  }
  return current.replace(/<!--[\s\S]*$/u, "");
}

/** The lines under the `## Review` heading, up to the next heading, without HTML comments. */
function reviewSection(body: string): string[] | undefined {
  const lines = withoutComments(body).split(/\r?\n/u);
  const start = lines.findIndex((line) => /^##\s+Review\s*$/iu.test(line));
  if (start === -1) return undefined;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{1,6}\s/u.test(line));
  return end === -1 ? rest : rest.slice(0, end);
}

export function checkReviewSection(body: string | null | undefined): ReviewCheck {
  const section = reviewSection(body ?? "");
  if (section === undefined) {
    return {
      ok: false,
      reason:
        "The description has no `## Review` section. Run /code-review (Standards, then Spec) and tick both lines.",
    };
  }
  const missing = reviews.filter(
    (name) =>
      !section.some((line) =>
        new RegExp(String.raw`^\s*[-*]\s+\[x\]\s+${name}\b`, "iu").test(line),
      ),
  );
  if (missing.length > 0) {
    return {
      ok: false,
      reason: `The Review section has no ticked line for: ${missing.join(", ")}. Run that review, then tick it.`,
    };
  }
  return { ok: true };
}

function main() {
  const result = checkReviewSection(process.env["PR_BODY"]);
  if (result.ok) {
    process.stdout.write("The Review section is there, with both reviews ticked.\n");
    return;
  }
  process.stderr.write(`${result.reason}\n`);
  process.exit(1);
}

if (import.meta.main) main();
