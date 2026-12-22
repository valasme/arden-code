import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DirectionProvider } from "@base-ui/react/direction-provider";
import type { ReactNode } from "react";

import { animationsDone } from "@/test/animations";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./dropdown-menu";
import { RadioGroup, RadioGroupButton } from "./radio-group";
import { Slider } from "./slider";
import { Switch } from "./switch";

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

/** Tells the parts the direction, for the keys that follow it: the page's `dir` only draws it. */
const RightToLeft = ({ children }: { children: ReactNode }) => (
  <DirectionProvider direction="rtl">{children}</DirectionProvider>
);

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
      <DropdownMenu>
        <DropdownMenuTrigger>•••</DropdownMenuTrigger>
        <DropdownMenuContent className="w-64">
          <DropdownMenuItem onChoose={() => {}}>
            Rename
            <DropdownMenuShortcut>F2</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuCheckboxItem checked>Pinned</DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>,
      { wrapper: RightToLeft },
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

  it("opens a submenu to the left with Left, and goes back with Right", async () => {
    const user = userEvent.setup();
    render(
      <div style={{ position: "fixed", left: 400, top: 4 }}>
        <DropdownMenu>
          <DropdownMenuTrigger>•••</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Move to</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuItem onChoose={() => {}}>Playground</DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>,
      { wrapper: RightToLeft },
    );
    await user.tab();
    await user.keyboard("{Enter}");
    const parent = screen.getByRole("menuitem", { name: "Move to" });
    await waitFor(() => {
      expect(parent).toHaveFocus();
    });

    await user.keyboard("{ArrowLeft}");

    const item = await screen.findByRole("menuitem", { name: "Playground" });
    await waitFor(() => {
      expect(item).toHaveFocus();
    });
    await animationsDone(document.body);
    expect(middleOf(item)).toBeLessThan(parent.getBoundingClientRect().left);

    await user.keyboard("{ArrowRight}");

    await waitFor(() => {
      expect(parent).toHaveFocus();
    });
  });

  it("puts a switch's thumb at its right when off and at its left when on", async () => {
    const user = userEvent.setup();
    render(<Switch aria-label="Sound" />, { wrapper: RightToLeft });
    const track = screen.getByRole("switch", { name: "Sound" });
    const thumb = track.querySelector("[data-slot=switch-thumb]");
    if (!thumb) throw new Error("the switch has no thumb");
    expect(middleOf(thumb)).toBeGreaterThan(middleOf(track));

    await user.click(track);
    await animationsDone(track);

    expect(middleOf(thumb)).toBeLessThan(middleOf(track));
  });

  it("fills a slider from its right, and Left moves it up", async () => {
    const user = userEvent.setup();
    render(<Slider aria-label="Zoom" min={80} max={200} defaultValue={[100]} />, {
      wrapper: RightToLeft,
    });
    const slider = await screen.findByRole("slider", { name: "Zoom" });
    const thumb = document.querySelector("[data-slot=slider-thumb]");
    const track = document.querySelector("[data-slot=slider-track]");
    if (!thumb || !track) throw new Error("the slider is not drawn");
    expect(middleOf(thumb)).toBeGreaterThan(middleOf(track));

    await user.tab();
    await user.keyboard("{ArrowLeft}");
    expect(slider).toHaveAttribute("aria-valuenow", "101");
    await user.keyboard("{ArrowRight}{ArrowRight}");
    expect(slider).toHaveAttribute("aria-valuenow", "99");
  });

  it("starts a row of joined buttons at the right, and Left goes to the next", async () => {
    const user = userEvent.setup();
    render(
      <RadioGroup aria-label="Theme" className="flex w-auto gap-0" defaultValue="light">
        <RadioGroupButton value="light">Light</RadioGroupButton>
        <RadioGroupButton value="dark">Dark</RadioGroupButton>
      </RadioGroup>,
      { wrapper: RightToLeft },
    );
    const light = screen.getByRole("radio", { name: "Light" });
    const dark = screen.getByRole("radio", { name: "Dark" });
    expect(middleOf(light)).toBeGreaterThan(middleOf(dark));

    await user.tab();
    // Held, as a finger holds it, until the option it leads to is chosen.
    await user.keyboard("{ArrowLeft>}");

    await waitFor(() => {
      expect(dark).toBeChecked();
    });
    expect(dark).toHaveFocus();
  });
});
