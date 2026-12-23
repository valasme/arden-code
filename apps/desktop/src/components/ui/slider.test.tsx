import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { contrastOn, everyTheme, inTheme, surface } from "@/test/colors";
import { drawnCornersOf, withCornerRadius } from "@/test/corners";

import { Slider } from "./slider";

import "@/styles/global.css";

function slot(name: string) {
  const element = document.querySelector(`[data-slot=${name}]`);
  if (!element) throw new Error(`the slider has no ${name}`);
  return element;
}

/** Where the thumb and the filled part are along the track, in pixels. */
function ends() {
  const track = slot("slider-track").getBoundingClientRect();
  const thumb = slot("slider-thumb").getBoundingClientRect();
  const range = slot("slider-range").getBoundingClientRect();
  return {
    before: thumb.left - track.left,
    after: track.right - thumb.right,
    // How far the filled part's end is from the thumb's middle.
    filled: Math.abs(range.right - (thumb.left + thumb.width / 2)),
  };
}

describe("Slider", () => {
  it("is a thin track with a thumb over its middle", async () => {
    render(
      <>
        <span id="zoom">Zoom</span>
        <Slider aria-labelledby="zoom" min={80} max={200} value={[100]} />
      </>,
    );
    expect(await screen.findByRole("slider", { name: "Zoom" })).toBeVisible();
    const track = slot("slider-track").getBoundingClientRect();
    const thumb = slot("slider-thumb").getBoundingClientRect();

    expect(thumb.width).toBe(16);
    expect(thumb.height).toBe(16);
    expect(track.height).toBeLessThanOrEqual(4);
    expect(thumb.top + thumb.height / 2).toBeCloseTo(track.top + track.height / 2, 0);
  });

  // Half of its height makes a track a pill, and half of its size a thumb a circle.
  it.each([
    { cornerRadius: "none", thumb: 0, track: 0 },
    { cornerRadius: "small", thumb: 4, track: 2 },
    { cornerRadius: "default", thumb: 7.2, track: 2 },
    { cornerRadius: "large", thumb: 8, track: 2 },
  ] as const)(
    "has the corners of a corner radius of $cornerRadius (#432)",
    async ({ cornerRadius, ...expected }) => {
      withCornerRadius(cornerRadius);
      render(<Slider aria-label="Zoom" min={80} max={200} value={[140]} />);
      await screen.findByRole("slider", { name: "Zoom" });

      const drawn = (name: string) => drawnCornersOf(slot(name));
      expect(drawn("slider-thumb")).toEqual(Array(4).fill(expected.thumb));
      expect(drawn("slider-track")).toEqual(Array(4).fill(expected.track));
      // The filled part has no corners of its own: the track cuts it to its shape.
      expect(drawn("slider-range")).toEqual([0, 0, 0, 0]);
      expect(getComputedStyle(slot("slider-track")).overflow).toBe("hidden");
    },
  );

  it("keeps the thumb inside the track's ends, with the filled part up to it", async () => {
    const { rerender } = render(<Slider aria-label="Zoom" min={80} max={200} value={[80]} />);
    await screen.findByRole("slider", { name: "Zoom" });
    expect(ends().before).toBeCloseTo(0, 0);

    rerender(<Slider aria-label="Zoom" min={80} max={200} value={[200]} />);
    expect(ends().after).toBeCloseTo(0, 0);

    rerender(<Slider aria-label="Zoom" min={80} max={200} value={[140]} />);
    expect(ends().filled).toBeLessThanOrEqual(1);
  });

  it.each(everyTheme)(
    "has a track that stands out 3:1 from the page and the cards it sits on, in the %s theme (#290)",
    (theme) => {
      inTheme(theme);
      render(<Slider aria-label="Zoom" min={80} max={200} value={[100]} />);
      const color = getComputedStyle(slot("slider-track")).backgroundColor;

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
    const thumb = await screen.findByRole("slider", { name: "Zoom" });
    expect(thumb).toHaveAttribute("aria-valuetext", "100%");

    thumb.focus();
    await user.keyboard("{ArrowRight}{ArrowRight}");

    expect(thumb).toHaveAttribute("aria-valuenow", "102");
    expect(thumb).toHaveAttribute("aria-valuetext", "102%");
  });

  it("has one thumb when given no value, as the control has one value (#290)", async () => {
    render(<Slider aria-label="Zoom" min={80} max={200} />);

    expect(await screen.findAllByRole("slider")).toHaveLength(1);
    expect(screen.getByRole("slider", { name: "Zoom" })).toHaveAttribute("aria-valuenow", "80");
  });

  it("moves by a step with the arrows, by ten with Page Up and Page Down, and to its ends with Home and End", async () => {
    const user = userEvent.setup();
    render(<Slider aria-label="Zoom" min={80} max={200} step={5} defaultValue={[100]} />);
    const slider = await screen.findByRole("slider", { name: "Zoom" });
    await user.tab();
    expect(slider).toHaveFocus();

    const after = async (keys: string) => {
      await user.keyboard(keys);
      return slider.getAttribute("aria-valuenow");
    };

    expect(await after("{ArrowRight}")).toBe("105");
    expect(await after("{ArrowUp}")).toBe("110");
    expect(await after("{ArrowLeft}{ArrowDown}")).toBe("100");
    expect(await after("{PageUp}")).toBe("150");
    expect(await after("{PageDown}")).toBe("100");
    expect(await after("{End}")).toBe("200");
    expect(await after("{ArrowRight}")).toBe("200");
    expect(await after("{Home}")).toBe("80");
  });

  it("does nothing when disabled, and Tab passes it", async () => {
    const user = userEvent.setup();
    render(
      <>
        <Slider aria-label="Zoom" min={80} max={200} defaultValue={[100]} disabled />
        <button type="button">After</button>
      </>,
    );

    await user.tab();

    expect(screen.getByRole("button", { name: "After" })).toHaveFocus();
    expect(Number(getComputedStyle(slot("slider")).opacity)).toBeLessThan(1);
  });
});
