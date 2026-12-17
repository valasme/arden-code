import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { contrastOn, inTheme, surface } from "@/test/colors";

import { Slider } from "./slider";

import "@/styles/global.css";

describe("Slider", () => {
  it("is a thin rounded track with a round thumb", () => {
    render(
      <>
        <span id="zoom">Zoom</span>
        <Slider aria-labelledby="zoom" min={80} max={200} value={[100]} />
      </>,
    );
    const thumb = screen.getByRole("slider", { name: "Zoom" }).getBoundingClientRect();
    const track = document.querySelector("[data-slot=slider-track]")?.getBoundingClientRect();

    const thumbStyle = getComputedStyle(screen.getByRole("slider", { name: "Zoom" }));

    expect(thumb.height).toBe(thumb.width);
    expect(thumbStyle.borderTopLeftRadius).not.toBe("0px");
    expect(track?.height).toBeLessThanOrEqual(4);
  });

  it.each(["light", "dark"] as const)(
    "has a track that stands out 3:1 from the page and the cards it sits on, in the %s theme (#290)",
    (theme) => {
      inTheme(theme);
      render(<Slider aria-label="Zoom" min={80} max={200} value={[100]} />);
      const track = document.querySelector("[data-slot=slider-track]");
      if (!track) throw new Error("the slider has no track");
      const color = getComputedStyle(track).backgroundColor;

      for (const name of ["background", "card"]) {
        expect(contrastOn(color, surface(name)), `the track on ${name}`).toBeGreaterThanOrEqual(3);
      }
    },
  );

  it("says the value it is at, as it moves, when nothing holds its value from outside (#290)", async () => {
    const user = userEvent.setup();
    render(
      <Slider
        aria-label="Zoom"
        min={80}
        max={200}
        defaultValue={[100]}
        getValueText={(value) => `${value}%`}
      />,
    );
    const thumb = screen.getByRole("slider", { name: "Zoom" });
    expect(thumb).toHaveAttribute("aria-valuetext", "100%");

    thumb.focus();
    await user.keyboard("{ArrowRight}{ArrowRight}");

    expect(thumb).toHaveAttribute("aria-valuenow", "102");
    expect(thumb).toHaveAttribute("aria-valuetext", "102%");
  });

  it("has one thumb when given no value, as the control has one value (#290)", () => {
    render(<Slider aria-label="Zoom" min={80} max={200} />);

    expect(screen.getAllByRole("slider")).toHaveLength(1);
    expect(screen.getByRole("slider", { name: "Zoom" })).toHaveAttribute("aria-valuenow", "80");
  });
});
