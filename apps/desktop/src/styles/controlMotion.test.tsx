import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { userEvent as realInput } from "vitest/browser";

import { sidebarRow } from "@/components/layout/sidebarRow";
import { BarButton, TitleBar } from "@/components/TitleBar";
import { Button } from "@/components/ui/button";
import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { paintTheme } from "@/lib/theme";
import { animationsDone, holdMotion, movesOf } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { everyTheme, inTheme } from "@/test/colors";
import { followFocusSource } from "@/test/outline";

import "@/styles/global.css";

const nothing = () => {};

/** The answer's pace, as ADR 0110 gives it. */
const answer = { duration: 100, curve: "cubic-bezier(0.33, 0, 0.67, 1)" };

const details = (
  <details>
    <summary className="hover:text-destructive">Details</summary>
    What was said
  </details>
);

describe("A control", () => {
  it.each([
    ["a button", () => <Button variant="outline">Copy details</Button>, "Copy details"],
    [
      "a row of the sidebar",
      () => (
        <a href="#session" className={sidebarRow}>
          Fix the build
        </a>
      ),
      "Fix the build",
    ],
    ["a button of the title bar", () => <BarButton>Sidebar</BarButton>, "Sidebar"],
    [
      "a choice from a list",
      () => (
        <Select
          label="Order"
          value="new"
          options={[{ value: "new", label: "Newest first" }]}
          onChoose={nothing}
        />
      ),
      "Newest first",
    ],
    ["the head of a disclosure", () => details, "Details"],
  ])("answers the pointer in 100 ms: %s", async (_, control, name) => {
    render(control());
    await holdMotion();
    const element = screen.getByText(name).closest("button, a, summary");
    if (!element) throw new Error("it is no control");

    await realInput.hover(element);

    const moves = movesOf(element);
    expect(moves.map((move) => move.property)).toContain(
      name === "Details" ? "color" : "background-color",
    );
    for (const move of moves) expect(move).toMatchObject(answer);
  });

  it("goes down in 100 ms when it is pressed", async () => {
    render(<Button>Send</Button>);
    const button = screen.getByRole("button", { name: "Send" });
    await realInput.hover(button);
    await animationsDone(button);
    await holdMotion();
    let pressed: ReturnType<typeof movesOf> = [];
    button.addEventListener("pointerdown", () => {
      requestAnimationFrame(() => {
        pressed = movesOf(button);
      });
    });

    await realInput.click(button, { delay: 100 });

    expect(pressed).toEqual([{ property: "translate", ...answer }]);
  });

  it.each(everyTheme)("can be read in %s, at rest and under the pointer", async (theme) => {
    inTheme(theme);
    const variants = ["default", "outline", "secondary", "ghost", "destructive", "link"] as const;
    render(
      <main>
        {variants.map((variant) => (
          <Button key={variant} variant={variant}>
            {variant}
          </Button>
        ))}
        <nav className="bg-sidebar">
          <a href="#session" className={sidebarRow}>
            Fix the build
          </a>
        </nav>
      </main>,
    );
    await expectNoAccessibilityViolations(document.body);

    for (const control of document.querySelectorAll("button, a")) {
      // oxlint-disable-next-line no-await-in-loop -- there is one pointer
      await realInput.hover(control);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await expectNoAccessibilityViolations(document.body);
    }
  });
});

describe("What never moves", () => {
  beforeEach(followFocusSource);

  it("is the focus outline", async () => {
    render(
      <>
        <Button variant="outline">Copy details</Button>
        <a href="#session" className={sidebarRow}>
          Fix the build
        </a>
        <Input aria-label="Search" />
      </>,
    );
    await holdMotion();

    for (const control of document.querySelectorAll("button, a, input")) {
      // oxlint-disable-next-line no-await-in-loop -- one Tab after the other
      await realInput.tab();
      expect(control).toHaveFocus();
      expect(getComputedStyle(control).outlineStyle).toBe("solid");
      expect(movesOf(control)).toEqual([]);
    }
  });

  it("is the highlight the arrow keys move in a menu", async () => {
    const user = userEvent.setup();
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger>Session actions</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onChoose={nothing}>Rename</DropdownMenuItem>
          <DropdownMenuItem onChoose={nothing}>Archive</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    const menu = await screen.findByRole("menu");
    await animationsDone(menu);
    menu.focus();
    await holdMotion();

    await user.keyboard("{ArrowDown}{ArrowDown}");

    const row = screen.getByRole("menuitem", { name: "Archive" });
    expect(row).toHaveAttribute("data-highlighted");
    expect(menu.getAnimations({ subtree: true })).toEqual([]);
  });

  it("is the highlight the arrow keys move in the command palette", async () => {
    const user = userEvent.setup();
    render(
      <Command search="" onSearchChange={nothing}>
        <CommandInput placeholder="Search" />
        <CommandList label="Commands">
          <CommandItem value="new" onChoose={nothing}>
            New session
          </CommandItem>
          <CommandItem value="open" onChoose={nothing}>
            Open Settings
          </CommandItem>
        </CommandList>
      </Command>,
    );
    screen.getByRole("combobox").focus();
    await animationsDone(document.body);
    await holdMotion();

    await user.keyboard("{ArrowDown}");

    expect(screen.getByRole("option", { name: "Open Settings" })).toHaveAttribute(
      "data-highlighted",
    );
    expect(document.body.getAnimations({ subtree: true })).toEqual([]);
  });

  it.each(["windows", "linux"] as const)("is a window button, on %s", async (platform) => {
    render(
      <TitleBar
        platform={platform}
        canGoBack
        canGoForward
        onBack={nothing}
        onForward={nothing}
        onSearch={nothing}
      />,
    );
    await holdMotion();

    for (const name of ["Minimize", "Maximize", "Close"]) {
      const button = screen.getByRole("button", { name });
      const rest = getComputedStyle(button).backgroundColor;
      // oxlint-disable-next-line no-await-in-loop -- there is one pointer
      await realInput.hover(button);
      expect(getComputedStyle(button).backgroundColor, name).not.toBe(rest);
      expect(movesOf(button), name).toEqual([]);
    }
  });

  it("is what a person types", async () => {
    const user = userEvent.setup();
    render(<Input aria-label="Search" />);
    await holdMotion();

    await user.type(screen.getByRole("textbox"), "abc");

    expect(document.body.getAnimations({ subtree: true })).toEqual([]);
  });

  it("is the theme: every control has its new colors at once", async () => {
    inTheme("light");
    render(<Button>Send</Button>);
    const button = screen.getByRole("button", { name: "Send" });
    await animationsDone(button);
    const light = getComputedStyle(button).backgroundColor;
    await holdMotion();

    paintTheme("dark");

    expect(getComputedStyle(button).backgroundColor).not.toBe(light);
    expect(document.body.getAnimations({ subtree: true })).toEqual([]);
  });
});
