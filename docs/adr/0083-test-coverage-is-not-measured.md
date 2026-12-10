# 0083. Test coverage is not measured

- Status: Accepted
- Date: 2026-12-10
- Supersedes the coverage line of [0019](0019-testing-and-quality-gates.md) (issue #346).

## Context

[ADR 0019](0019-testing-and-quality-gates.md) said that coverage would be tracked but not enforced, and the
plan repeated it. Nothing ever tracked it: no coverage tool is installed, no script makes a report, and CI keeps
none (audit finding F-318). The sentence promised a number nobody could find.

## Decision

- Test coverage is not measured. The plan and this ADR say so, instead of saying that it is tracked.
- What keeps the tests honest is how they are written: test first, through public interfaces, at seams agreed
  before the test (`CONTRIBUTING.md`), and reviewed against the issue's spec before a merge.
- If coverage is wanted later, a new ADR adds the reports (for example Vitest's V8 coverage and
  `cargo llvm-cov`) and says who reads them, since a number nobody reads is the problem this one records.

## Consequences

- No document claims a measurement that does not exist.
- An untested path is found by review, not by a report.
