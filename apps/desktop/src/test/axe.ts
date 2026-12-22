import axe from "axe-core";

import { animationsDone, fadesDone } from "./animations";

/** Fails the test with a readable list of what the rules find in `container`. */
async function expectNone(container: axe.ElementContext, runOnly: axe.RunOnly) {
  const results = await axe.run(container, { runOnly });
  if (results.violations.length > 0) {
    const lines = results.violations.map((violation) => {
      const elements = violation.nodes
        .slice(0, 5)
        .map((node) => `    ${node.target.join(" ")}: ${node.html.slice(0, 200)}`)
        .join("\n");
      return `- ${violation.id}: ${violation.help} (${violation.nodes.length} nodes)\n${elements}`;
    });
    throw new Error(`Accessibility violations:\n${lines.join("\n")}`);
  }
}

/**
 * What keeps the focus in an open menu or popover: it is hidden from a screen reader, and sends the
 * focus on as soon as it gets it, which WCAG allows and axe cannot see.
 */
const focusGuards = [["[data-base-ui-focus-guard]"]];

/**
 * Fails the test with a readable list when the rendered markup has WCAG 2.2 AA violations, once what
 * moves is at rest: halfway through a fade a color is neither the one before nor the one after.
 */
export async function expectNoAccessibilityViolations(container: Element) {
  await animationsDone(container);
  await fadesDone(container);
  return expectNone(
    { include: [container], exclude: focusGuards },
    {
      type: "tag",
      values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
    },
  );
}

/**
 * Fails the test when the page's landmarks or headings would mislead someone who moves by them with
 * a screen reader: two banners, two regions of one name, a heading level left out, or content that
 * is in no landmark. These are axe's advice, not part of WCAG. The handles that resize the side
 * panels stand between two landmarks, and belong to neither. While the inspector covers the session,
 * the session's own main region and title are hidden from everyone, so `covered` looks for neither.
 */
export function expectSoundStructure({ covered = false } = {}) {
  const page = { include: [["html"]], exclude: [['[data-slot="resizable-handle"]']] };
  return expectNone(page, {
    type: "rule",
    values: [
      "empty-heading",
      "heading-order",
      "landmark-banner-is-top-level",
      "landmark-complementary-is-top-level",
      "landmark-contentinfo-is-top-level",
      "landmark-main-is-top-level",
      "landmark-no-duplicate-banner",
      "landmark-no-duplicate-contentinfo",
      "landmark-no-duplicate-main",
      "landmark-unique",
      "region",
      ...(covered ? [] : ["landmark-one-main", "page-has-heading-one"]),
    ],
  });
}
