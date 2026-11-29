import { describe, expect, it } from "vitest";

import { checkReviewSection, type ReviewCheck } from "../../../../scripts/pr-review";

const reasonOf = (result: ReviewCheck) => (result.ok ? "" : result.reason);

const reviewed = `## What changed

Something.

## Review

- [x] Standards: no findings
- [x] Spec: matches #12
`;

describe("A pull request's Review section", () => {
  it("passes when both reviews are ticked", () => {
    expect(checkReviewSection(reviewed)).toEqual({ ok: true });
  });

  it("fails when the description has no Review section", () => {
    const result = checkReviewSection("## What changed\n\nSomething.\n");
    expect(result).toMatchObject({ ok: false });
  });

  it("fails when the description is empty", () => {
    expect(checkReviewSection("")).toMatchObject({ ok: false });
    expect(checkReviewSection(null)).toMatchObject({ ok: false });
  });

  it("fails when a review is not ticked, and says which", () => {
    const body = reviewed.replace("- [x] Spec", "- [ ] Spec");
    const result = checkReviewSection(body);
    expect(result).toMatchObject({ ok: false });
    expect(reasonOf(result)).toMatch(/Spec/u);
    expect(reasonOf(result)).not.toMatch(/Standards/u);
  });

  it("fails when a review is missing from the section", () => {
    const body = "## Review\n\n- [x] Standards: no findings\n";
    const result = checkReviewSection(body);
    expect(result).toMatchObject({ ok: false });
    expect(reasonOf(result)).toMatch(/Spec/u);
  });

  it("does not count a tick under another heading", () => {
    const body =
      "## Review\n\n- [ ] Standards\n- [ ] Spec\n\n## Checks\n\n- [x] Standards\n- [x] Spec\n";
    expect(checkReviewSection(body)).toMatchObject({ ok: false });
  });

  it("takes an upper-case X, and the lines in any order", () => {
    const body = "## Review\r\n\r\n- [X] Spec: fine\r\n- [x] Standards: fine\r\n";
    expect(checkReviewSection(body)).toEqual({ ok: true });
  });

  it("ignores the template's comments", () => {
    const body = "## Review\n\n<!-- - [x] Standards -->\n<!-- - [x] Spec -->\n";
    expect(checkReviewSection(body)).toMatchObject({ ok: false });
  });

  it("ignores a comment that only shows once an inner one is taken out", () => {
    const body = "## Review\n\n<!<!-- -->--\n- [x] Standards\n- [x] Spec\n-->\n";
    expect(checkReviewSection(body)).toMatchObject({ ok: false });
  });

  it("ignores what follows a comment that is never closed", () => {
    const body = "## Review\n\n<!--\n- [x] Standards\n- [x] Spec\n";
    expect(checkReviewSection(body)).toMatchObject({ ok: false });
  });
});
