import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { animationsDone, holdMotion, movesOf } from "@/test/animations";

import { Switch } from "./switch";

import "@/styles/global.css";

const rect = (element: Element) => element.getBoundingClientRect();

function parts() {
  const track = screen.getByRole("switch", { name: "Sound" });
  const thumb = track.querySelector("[data-slot=switch-thumb]");
  if (!thumb) throw new Error("the switch has no thumb");
  return { track, thumb };
}

describe("Switch", () => {
  it("is a bordered track whose thumb sits inset at the start when off and at the end when on", async () => {
    const user = userEvent.setup();
    render(<Switch aria-label="Sound" />);
    const { track, thumb } = parts();

    expect(getComputedStyle(track).borderTopWidth).toBe("1px");
    expect(rect(thumb).width).toBe(rect(thumb).height);
    // Off: the thumb keeps 2px of the track around it, on the start side.
    expect(rect(thumb).left - rect(track).left).toBeCloseTo(3, 0);
    expect(rect(thumb).top - rect(track).top).toBeCloseTo(3, 0);

    await user.click(track);

    expect(track).toBeChecked();
    await animationsDone(track);
    expect(rect(track).right - rect(thumb).right).toBeCloseTo(3, 0);
  });

  it("has a thumb that slides from one end to the other, and rests there at first", async () => {
    const user = userEvent.setup();
    render(<Switch aria-label="Sound" defaultChecked />);
    const { track, thumb } = parts();
    expect(document.getAnimations()).toEqual([]);
    const on = rect(thumb).left;
    await holdMotion();

    await user.click(track);

    expect(movesOf(thumb)).toContainEqual({
      property: "translate",
      duration: 240,
      curve: "cubic-bezier(0, 0, 0, 1)",
    });
    expect(rect(thumb).left, "it leaves from where it was").toBeCloseTo(on, 0);
    for (const move of thumb.getAnimations()) move.finish();
    expect(rect(thumb).left - rect(track).left).toBeCloseTo(3, 0);
  });

  it("starts at the right in a language read right to left", async () => {
    const user = userEvent.setup();
    render(
      <div dir="rtl">
        <Switch aria-label="Sound" />
      </div>,
    );
    const { track, thumb } = parts();
    expect(rect(track).right - rect(thumb).right).toBeCloseTo(3, 0);

    await user.click(track);
    await animationsDone(track);

    expect(rect(thumb).left - rect(track).left).toBeCloseTo(3, 0);
  });

  it("grows whole with the zoom, its thumb too", async () => {
    const root = document.documentElement;
    root.style.setProperty("--zoom", "2");
    onTestFinished(() => {
      root.style.removeProperty("--zoom");
    });
    render(<Switch aria-label="Sound" defaultChecked />);
    const { track, thumb } = parts();

    expect([rect(track).width, rect(track).height]).toEqual([64, 36]);
    // All but the border, which stays a pixel.
    expect(rect(thumb).height).toBe(26);
    expect(rect(track).right - rect(thumb).right).toBeCloseTo(5, 0);
  });

  it("fills the track when on, so on and off differ by more than where the thumb is", async () => {
    const user = userEvent.setup();
    render(<Switch aria-label="Sound" />);
    const { track } = parts();
    const off = getComputedStyle(track).backgroundColor;

    await user.click(track);
    await animationsDone(track);

    expect(getComputedStyle(track).backgroundColor).not.toBe(off);
  });

  it("is named and described by the page, and its label turns it on", async () => {
    const user = userEvent.setup();
    render(
      <>
        <label htmlFor="sound">Sound</label>
        <p id="sound-note">Plays when a session waits for you.</p>
        <Switch id="sound" aria-describedby="sound-note" />
      </>,
    );
    const { track } = parts();
    expect(track).toHaveAccessibleDescription("Plays when a session waits for you.");

    await user.click(screen.getByText("Sound"));

    expect(track).toBeChecked();
  });

  it("turns on and off with Space and with Enter", async () => {
    const user = userEvent.setup();
    const changes: boolean[] = [];
    render(<Switch aria-label="Sound" onCheckedChange={(checked) => changes.push(checked)} />);

    await user.tab();
    expect(parts().track).toHaveFocus();
    await user.keyboard(" ");
    expect(parts().track).toBeChecked();
    await user.keyboard("{Enter}");
    expect(parts().track).not.toBeChecked();

    expect(changes).toEqual([true, false]);
  });

  it("does nothing when disabled, and Tab passes it", async () => {
    const user = userEvent.setup();
    const changes: boolean[] = [];
    render(
      <>
        <Switch aria-label="Sound" disabled onCheckedChange={(checked) => changes.push(checked)} />
        <button type="button">After</button>
      </>,
    );
    expect(parts().track).toBeDisabled();

    await user.click(parts().track);
    await user.tab();

    expect(screen.getByRole("button", { name: "After" })).toHaveFocus();
    expect(changes).toEqual([]);
  });
});
