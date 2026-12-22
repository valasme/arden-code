import { withCornerRadius } from "@/test/corners";

import "@/styles/global.css";

/** What a step of the scale draws, in CSS pixels at 100%. */
function corner(step: string): number {
  const probe = document.createElement("span");
  probe.className = step;
  document.body.append(probe);
  const size = Number.parseFloat(getComputedStyle(probe).borderTopLeftRadius);
  probe.remove();
  return Math.round(size * 100) / 100;
}

// Written out whole, so Tailwind finds them.
const steps = ["rounded-xs", "rounded-sm", "rounded-md", "rounded-lg", "rounded-xl"];

describe("the Corner radius setting (#407)", () => {
  it("draws the corners the app always had at Default", () => {
    withCornerRadius("default");

    expect(steps.map(corner)).toEqual([2, 3.2, 5.2, 7.2, 11.2]);
  });

  it("makes every step square at None", () => {
    withCornerRadius("none");

    expect(steps.map(corner)).toEqual([0, 0, 0, 0, 0]);
  });

  it("makes every step less round at Small, and rounder at Large", () => {
    const [small = [], usual = [], large = []] = (["small", "default", "large"] as const).map(
      (choice) => {
        withCornerRadius(choice);
        return steps.map(corner);
      },
    );

    for (const [index, size] of usual.entries()) {
      expect(small[index]).toBeGreaterThan(0);
      expect(small[index]).toBeLessThan(size);
      expect(large[index]).toBeGreaterThan(size);
    }
  });

  it("leaves a round shape round at every choice", () => {
    for (const choice of ["none", "large"] as const) {
      withCornerRadius(choice);
      expect(corner("rounded-full")).toBeGreaterThan(9999);
    }
  });
});
