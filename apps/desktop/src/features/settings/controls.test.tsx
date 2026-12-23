import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { userEvent as pointer } from "vitest/browser";

import { contrastRatio, oklchToSrgb, parseColor } from "@/lib/contrast";
import { animationsDone } from "@/test/animations";
import { everyTheme, inTheme } from "@/test/colors";

import { ChoiceControl, RangeControl } from "./controls";

import "@/styles/global.css";

const options = [
  { value: "system", label: "Same as the system" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const;

function renderChoice(onChange: (value: string) => void = () => {}) {
  return render(
    <>
      <h2 id="theme-label">Theme</h2>
      <p id="theme-description">Light or dark.</p>
      <ChoiceControl id="theme" value="system" options={options} onChange={onChange} />
    </>,
  );
}

describe("ChoiceControl", () => {
  it("is one radio group of joined buttons in a row", () => {
    renderChoice();
    const group = screen.getByRole("radiogroup", { name: "Theme" });
    const [first, second, third] = screen
      .getAllByRole("radio")
      .map((radio) => radio.getBoundingClientRect());

    expect(group).toBeVisible();
    expect(screen.getByRole("radio", { name: "Same as the system" })).toBeChecked();
    // Side by side, each starting where the one before ends.
    expect(second?.top).toBe(first?.top);
    expect(second?.left).toBeCloseTo(first?.right ?? 0, 0);
    expect(third?.left).toBeCloseTo(second?.right ?? 0, 0);
  });

  it("chooses an option when its button is pressed", async () => {
    const user = userEvent.setup();
    const chosen: string[] = [];
    renderChoice((value) => chosen.push(value));

    await user.click(screen.getByRole("radio", { name: "Dark" }));

    expect(chosen).toEqual(["dark"]);
  });

  describe.each(everyTheme)("in the %s theme", (theme) => {
    beforeEach(() => {
      inTheme(theme);
    });

    it("keeps the chosen option's label readable under the pointer", async () => {
      renderChoice();
      const chosen = screen.getByRole("radio", { name: "Same as the system" });

      // The browser's own pointer, so that :hover applies.
      await pointer.hover(chosen);

      // Its words are on the mark of the chosen option, which slides from one to the next (#411).
      const mark = chosen.querySelector("[data-slot=sliding-mark]")!;
      await animationsDone(chosen);
      const { color } = getComputedStyle(chosen);
      const { backgroundColor } = getComputedStyle(mark);
      const ratio = contrastRatio(
        oklchToSrgb(parseColor(color)),
        oklchToSrgb(parseColor(backgroundColor)),
      );
      expect(ratio).toBeGreaterThanOrEqual(4.5);
    });

    it("still answers the pointer on an option that is not chosen", async () => {
      renderChoice();
      const other = screen.getByRole("radio", { name: "Dark" });
      const atRest = getComputedStyle(other).backgroundColor;

      await pointer.hover(other);
      await animationsDone(other);

      expect(getComputedStyle(other).backgroundColor).not.toBe(atRest);
    });
  });
});

/** The control as a setting uses it: shown as it moves, and saved. */
function renderRange() {
  const shown: number[] = [];
  const saved: number[] = [];
  function Zoom() {
    const [value, setValue] = useState(100);
    return (
      <>
        <h2 id="zoom-label">Zoom</h2>
        <p id="zoom-description">The size of everything.</p>
        <RangeControl
          id="zoom"
          value={value}
          min={80}
          max={200}
          step={5}
          format={(at) => `${at}%`}
          onPreview={(at) => {
            shown.push(at);
            setValue(at);
          }}
          onCommit={async (at) => {
            saved.push(at);
          }}
        />
      </>
    );
  }
  render(<Zoom />);
  return { shown, saved };
}

describe("RangeControl", () => {
  it("is named and described by its row, and says its value the way people read it", async () => {
    renderRange();
    const slider = await screen.findByRole("slider", { name: "Zoom" });

    expect(slider).toHaveAccessibleDescription("The size of everything.");
    expect(slider).toHaveAttribute("aria-valuetext", "100%");
  });

  it("shows every step of a drag, and saves once, when it is let go", async () => {
    const { shown, saved } = renderRange();
    const thumb = document.querySelector("[data-slot=slider-thumb]");
    const track = document.querySelector("[data-slot=slider]");
    if (!thumb || !track) throw new Error("the slider is not drawn");
    const { width, height } = track.getBoundingClientRect();

    // The browser's own pointer: pressed on the thumb, moved along the track, let go at its end.
    await pointer.dragAndDrop(thumb, track, {
      targetPosition: { x: width - 1, y: height / 2 },
      steps: 8,
    });

    expect(shown.length).toBeGreaterThan(1);
    expect(shown.at(-1)).toBe(200);
    expect(saved).toEqual([200]);
  });

  it("saves at every press of a key, as each is a choice of its own", async () => {
    const user = userEvent.setup();
    const { saved } = renderRange();

    (await screen.findByRole("slider", { name: "Zoom" })).focus();
    await user.keyboard("{ArrowRight}{ArrowRight}{ArrowLeft}");

    expect(saved).toEqual([105, 110, 105]);
  });

  it("shows the value it had again when the one chosen cannot be saved", async () => {
    const user = userEvent.setup();
    render(
      <>
        <h2 id="zoom-label">Zoom</h2>
        <RangeControl
          id="zoom"
          value={100}
          min={80}
          max={200}
          step={5}
          format={(at) => `${at}%`}
          onCommit={() => Promise.reject(new Error("the disk is full"))}
        />
      </>,
    );
    const slider = await screen.findByRole("slider", { name: "Zoom" });

    slider.focus();
    await user.keyboard("{ArrowRight}");

    await waitFor(() => {
      expect(slider).toHaveAttribute("aria-valuetext", "100%");
    });
    expect(screen.getByText("100%")).toBeVisible();
  });
});
