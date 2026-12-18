import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { animationsDone } from "@/test/animations";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "./dropdown-menu";

import "@/styles/global.css";

/**
 * The shared parts drawn right to left, as a language such as Arabic or Hebrew would draw them: what
 * sits at the end of a line in English sits at its left (#343, F-322).
 */
beforeEach(() => {
  document.documentElement.dir = "rtl";
});

afterEach(() => {
  document.documentElement.removeAttribute("dir");
});

const middleOf = (element: Element) => {
  const box = element.getBoundingClientRect();
  return box.left + box.width / 2;
};

describe("Right to left", () => {
  it("puts a dialog's close button at its left", async () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Rename session</DialogTitle>
          <DialogDescription>Give the session a name.</DialogDescription>
        </DialogContent>
      </Dialog>,
    );

    const dialog = await screen.findByRole("dialog");
    await animationsDone(dialog);
    const close = screen.getByRole("button", { name: "Close" });
    expect(middleOf(close)).toBeLessThan(middleOf(dialog));
  });

  it("puts a menu's shortcuts and check marks at the left of its items", async () => {
    const user = userEvent.setup();
    render(
      <DropdownMenu dir="rtl">
        <DropdownMenuTrigger>•••</DropdownMenuTrigger>
        <DropdownMenuContent className="w-64">
          <DropdownMenuItem>
            Rename
            <DropdownMenuShortcut>F2</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuCheckboxItem checked>Pinned</DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    await user.click(screen.getByRole("button", { name: "•••" }));
    const menu = await screen.findByRole("menu");
    await animationsDone(menu);

    const rename = screen.getByRole("menuitem", { name: /Rename/ });
    expect(middleOf(screen.getByText("F2"))).toBeLessThan(middleOf(rename));
    const pinned = screen.getByRole("menuitemcheckbox", { name: "Pinned" });
    const mark = pinned.querySelector("svg");
    if (!mark) throw new Error("the check mark");
    expect(middleOf(mark)).toBeLessThan(middleOf(pinned));
  });
});
