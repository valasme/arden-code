import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { Toaster } from "@/components/Toaster";
import { holdMotion, movesOf } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";

import { CopyButton } from "./CopyButton";

import "@/styles/global.css";

function renderButton() {
  return render(
    <main>
      <CopyButton text="src/session.rs" copied="Copied the path" aria-label="Copy the path" />
      <Toaster />
    </main>,
  );
}

const button = () => screen.getByRole("button", { name: "Copy the path" });
const shown = () => button().querySelector("svg")?.getAttribute("class");

describe("CopyButton", () => {
  it("copies its text, says so in a notice, and shows a check in its place", async () => {
    const user = userEvent.setup();
    const { container } = renderButton();
    expect(shown()).toContain("lucide-copy");

    await user.click(button());

    await expect(navigator.clipboard.readText()).resolves.toBe("src/session.rs");
    expect(await screen.findByText("Copied the path")).toBeInTheDocument();
    expect(shown()).toContain("lucide-check");
    await expectNoAccessibilityViolations(container);
  });

  it("shows the copy mark again after two seconds", async () => {
    const user = userEvent.setup();
    renderButton();
    await user.click(button());
    await waitFor(() => {
      expect(shown()).toContain("lucide-check");
    });

    await waitFor(
      () => {
        expect(shown()).toContain("lucide-copy");
      },
      { timeout: 4000 },
    );
  });

  it("has a check that comes in where the copy mark was, which itself rests at first", async () => {
    const user = userEvent.setup();
    renderButton();
    expect(button().getAnimations({ subtree: true })).toEqual([]);
    await holdMotion();

    await user.click(button());

    await waitFor(() => {
      const check = button().querySelector(".lucide-check");
      if (!check) throw new Error("no check");
      const pace = { duration: 160, curve: "cubic-bezier(0, 0, 0, 1)" };
      expect(movesOf(check)).toEqual([
        { property: "opacity", ...pace },
        { property: "scale", ...pace },
      ]);
      expect(getComputedStyle(check).opacity).toBe("0");
    });
  });

  it("says why when it could not copy, and shows no check", async () => {
    const user = userEvent.setup();
    renderButton();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("no clipboard"));

    await user.click(button());

    expect(await screen.findByRole("button", { name: "Copy details" })).toBeInTheDocument();
    expect(shown()).toContain("lucide-copy");
  });
});
