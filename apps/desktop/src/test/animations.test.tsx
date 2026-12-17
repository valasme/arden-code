import { render, screen } from "@testing-library/react";

import { animationsDone } from "./animations";

import "@/styles/global.css";

describe("animationsDone", () => {
  it("waits for what is opening, and not for a spinner that turns until its work is done", async () => {
    render(
      <section aria-label="Plugins">
        <p className="animate-in fade-in-0 animation-duration-open">Opening</p>
        <output aria-label="Refreshing" className="animate-spin" />
      </section>,
    );
    const section = screen.getByRole("region", { name: "Plugins" });
    const opening = screen.getByText("Opening").getAnimations()[0];

    await animationsDone(section);

    expect(opening?.playState, "the opening is over").toBe("finished");
    expect(
      screen.getByRole("status", { name: "Refreshing" }).getAnimations()[0]?.playState,
      "the spinner still turns",
    ).toBe("running");
  });
});
