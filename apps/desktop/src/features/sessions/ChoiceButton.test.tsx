import { render, screen } from "@testing-library/react";
import { BrainIcon } from "lucide-react";

import { ChoiceButton } from "./ChoiceButton";

import "@/styles/global.css";

describe("ChoiceButton", () => {
  it("draws its icon 16 px wide, in the color of its label", () => {
    render(<ChoiceButton icon={BrainIcon} value="Opus 5.5" aria-label="Model: Opus 5.5" />);

    const button = screen.getByRole("button", { name: "Model: Opus 5.5" });
    const icon = button.querySelector("svg");
    const label = button.querySelector("span");
    if (!icon || !label) throw new Error("The button has no icon or no label.");

    expect(getComputedStyle(icon).width).toBe("16px");
    expect(getComputedStyle(icon).color).toBe(getComputedStyle(label).color);
  });

  it("draws no border, so the menus read as one quiet line (ADR 0045)", () => {
    render(<ChoiceButton icon={BrainIcon} value="Opus 5.5" aria-label="Model: Opus 5.5" />);

    const button = screen.getByRole("button", { name: "Model: Opus 5.5" });

    expect(getComputedStyle(button).borderTopColor).toBe("rgba(0, 0, 0, 0)");
  });

  it("narrows to its line, cutting its value short, when the line is narrower than it (#327)", () => {
    // The lower line of the message box, at the smallest window and largest zoom: the label is
    // wider than the line, as a wider font such as Windows' makes it there.
    render(
      <div className="flex min-w-0 flex-wrap" style={{ width: 120 }}>
        <ChoiceButton
          icon={BrainIcon}
          value="A model with a name far too long for the line"
          aria-label="Model: a long one"
        />
      </div>,
    );

    const button = screen.getByRole("button", { name: "Model: a long one" });
    const line = button.parentElement;
    if (!line) throw new Error("The button has no line.");

    expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(
      line.getBoundingClientRect().right,
    );
    expect(line.scrollWidth).toBeLessThanOrEqual(line.clientWidth);
  });
});
