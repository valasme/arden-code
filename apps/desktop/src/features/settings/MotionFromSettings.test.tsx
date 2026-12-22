import { render, screen, waitFor } from "@testing-library/react";
import * as m from "motion/react-m";

import { travelling } from "@/lib/motion";
import { frameDrawn } from "@/test/animations";

import { MotionFor } from "./MotionFromSettings";

/** A box that Motion moves to its new place, and fades. */
function Box({ reduced, moved = false }: { reduced: boolean; moved?: boolean }) {
  return (
    <MotionFor reduced={reduced}>
      <m.div
        layout
        animate={{ opacity: moved ? 0.5 : 1 }}
        transition={travelling}
        data-testid="box"
        style={{ width: 20, height: 20, marginLeft: moved ? 200 : 0 }}
      />
    </MotionFor>
  );
}

const drawn = () => {
  const box = screen.getByTestId("box");
  const { left } = box.parentElement!.getBoundingClientRect();
  return {
    left: Math.round(box.getBoundingClientRect().left - left),
    opacity: Number(getComputedStyle(box).opacity),
  };
};

describe("What Motion moves", () => {
  it("is in its place at once when motion was reduced after it was drawn", async () => {
    const { rerender } = render(<Box reduced={false} />);
    await frameDrawn();

    rerender(<Box reduced />);
    rerender(<Box reduced moved />);
    await frameDrawn();

    expect(drawn()).toEqual({ left: 200, opacity: 0.5 });
  });

  it("moves again when motion no longer is reduced", async () => {
    const { rerender } = render(<Box reduced />);
    await frameDrawn();

    rerender(<Box reduced={false} />);
    rerender(<Box reduced={false} moved />);

    const between: number[] = [];
    await waitFor(async () => {
      await frameDrawn();
      const { left, opacity } = drawn();
      if (left > 0 && left < 200) between.push(left);
      expect(opacity).toBe(0.5);
    });
    expect(between, "it was on its way").not.toEqual([]);
  });
});
