import { render, screen } from "@testing-library/react";

import { focusArea } from "./areas";

/**
 * F6 puts the focus on the first control of an area that can take it (#327): one that is hidden,
 * inert or inside a disabled group is passed over, and the area itself takes the focus when none
 * can.
 */
describe("focusArea", () => {
  it("passes over a control that is hidden, inert or in a disabled group", () => {
    render(
      <section data-area="sidebar" aria-label="Sidebar">
        <div hidden>
          <button type="button">Hidden</button>
        </div>
        <div inert>
          <button type="button">Inert</button>
        </div>
        <fieldset disabled>
          <button type="button">In a disabled group</button>
        </fieldset>
        <button type="button">Reachable</button>
      </section>,
    );

    focusArea("sidebar");

    expect(screen.getByRole("button", { name: "Reachable" })).toHaveFocus();
  });

  it("puts the focus on the area itself when nothing in it can take it", () => {
    render(
      <section data-area="sidebar" aria-label="Sidebar">
        <div style={{ display: "none" }}>
          <button type="button">Hidden</button>
        </div>
        <fieldset disabled>
          <button type="button">In a disabled group</button>
        </fieldset>
      </section>,
    );

    focusArea("sidebar");

    expect(screen.getByRole("region", { name: "Sidebar" })).toHaveFocus();
  });
});
