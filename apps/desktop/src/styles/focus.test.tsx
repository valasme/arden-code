import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { trackFocusSource } from "@/lib/focusSource";
import { animationsDone } from "@/test/animations";

import "@/styles/global.css";

const outlineOf = (element: Element) => getComputedStyle(element).outlineStyle;

/**
 * Focus shows for the keyboard only (plan section 7.4, #209): what moved the focus last, not the
 * engine's own guess, decides. The engine guesses "keyboard" for a text field focused by a click and
 * for one focused at launch, and carries that guess into a menu.
 */
describe("the focus outline", () => {
  let stop: () => void;
  beforeEach(() => {
    stop = trackFocusSource(document);
  });
  afterEach(() => {
    stop();
    delete document.documentElement.dataset["focusBy"];
  });

  it("shows when the keyboard moves the focus", async () => {
    const user = userEvent.setup();
    render(<button type="button">Plain</button>);

    await user.tab();

    expect(screen.getByRole("button", { name: "Plain" })).toHaveFocus();
    expect(outlineOf(screen.getByRole("button", { name: "Plain" }))).toBe("solid");
  });

  it("does not show when a click puts the focus in a text field", async () => {
    const user = userEvent.setup();
    render(<textarea aria-label="Message" />);

    await user.click(screen.getByRole("textbox", { name: "Message" }));

    expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
    expect(outlineOf(screen.getByRole("textbox", { name: "Message" }))).toBe("none");
  });

  it("does not show on what the app focuses before the person has done anything", () => {
    render(<textarea aria-label="Message" />);

    screen.getByRole("textbox", { name: "Message" }).focus();

    expect(outlineOf(screen.getByRole("textbox", { name: "Message" }))).toBe("none");
  });

  it("does not come once the person types in a field a click focused", async () => {
    const user = userEvent.setup();
    render(<textarea aria-label="Message" />);

    await user.click(screen.getByRole("textbox", { name: "Message" }));
    await user.keyboard("hello");

    expect(outlineOf(screen.getByRole("textbox", { name: "Message" }))).toBe("none");
  });

  it("never shows on a menu's rows, whose highlight already marks them", async () => {
    const user = userEvent.setup();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger>Agent</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Claude</DropdownMenuItem>
          <DropdownMenuItem>Demo agent</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    // Opened and walked by the keyboard, the most likely case for an outline.
    await user.tab();
    await user.keyboard("{Enter}");
    const menu = await screen.findByRole("menu");
    await animationsDone(menu);
    await user.keyboard("{ArrowDown}");

    const row = screen.getByRole("menuitem", { name: "Demo agent" });
    expect(row).toHaveFocus();
    expect(outlineOf(row)).toBe("none");
    expect(outlineOf(menu)).toBe("none");
  });
});
