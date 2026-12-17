import { render } from "@testing-library/react";

import { ActionRow } from "@/features/settings/ActionRow";

import { ChangeOutcome } from "./ChangeOutcome";

import "@/styles/global.css";

/**
 * A live region a screen reader can hear is one it knew of before it filled (#304): an empty one
 * stays in the accessibility tree, and takes no room on screen.
 */
const expectHeardWhenItFills = (region: Element | null) => {
  expect(region).not.toBeNull();
  expect(region!.checkVisibility(), "in the accessibility tree").toBe(true);
  expect(region!.getBoundingClientRect().height, "no room on screen").toBeLessThanOrEqual(1);
};

it("a plugin change's outcome keeps its live region while there is nothing to say", () => {
  const { container } = render(
    <div className="flex flex-col gap-4">
      <ChangeOutcome
        underWay="Installing…"
        change={{ isPending: false, data: undefined, error: null }}
      />
    </div>,
  );

  expectHeardWhenItFills(container.querySelector("[aria-live]"));
});

it("a settings action's status stays there while it has nothing to say", () => {
  const { container } = render(
    <ActionRow
      id="export"
      label="Export"
      description="Saves a file."
      button="Export…"
      onClick={() => {}}
      waiting={{ shown: false, text: "Waiting for the file dialog…", slow: false }}
    />,
  );

  expectHeardWhenItFills(container.querySelector('[role="status"]'));
});
