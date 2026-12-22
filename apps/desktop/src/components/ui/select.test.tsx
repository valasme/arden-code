import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { animationsDone, holdMotion, menuClosed, moveOf, openMenu } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { choicesClosed, choose, openChoices } from "@/test/choices";

import { Button } from "./button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "./dropdown-menu";
import { Select } from "./select";

import "@/styles/global.css";

const fruits = [
  { value: "apple", label: "Apple" },
  { value: "banana", label: "Banana" },
  { value: "blueberry", label: "Blueberry" },
  { value: "cherry", label: "Cherry" },
] as const;

type Fruit = (typeof fruits)[number]["value"];

function Basket({ first = "apple" }: { first?: Fruit | null }) {
  const [fruit, setFruit] = useState(first);
  return (
    <>
      <Select
        label="Fruit"
        options={fruits}
        value={fruit}
        placeholder="Choose a fruit"
        onChoose={setFruit}
      />
      <Button>Next</Button>
    </>
  );
}

const control = () => screen.getByRole("combobox", { name: "Fruit" });

describe("A list of choices", () => {
  it("shows what is chosen, and lists the choices with that one marked", async () => {
    const user = userEvent.setup();
    render(<Basket first="banana" />);
    expect(control()).toHaveTextContent("Banana");

    const list = await openChoices(user, control());

    const choices = within(list).getAllByRole("option");
    expect(choices.map((choice) => choice.textContent)).toEqual([
      "Apple",
      "Banana",
      "Blueberry",
      "Cherry",
    ]);
    expect(within(list).getByRole("option", { selected: true })).toHaveTextContent("Banana");
  });

  it("asks for a choice while there is none", async () => {
    const user = userEvent.setup();
    render(<Basket first={null} />);
    expect(control()).toHaveTextContent("Choose a fruit");

    await choose(user, control(), "Cherry");

    expect(control()).toHaveTextContent("Cherry");
  });

  it("is worked with the keyboard: opened, walked to its ends, and chosen from", async () => {
    const user = userEvent.setup();
    render(<Basket first="banana" />);

    await user.tab();
    expect(control()).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    const list = await screen.findByRole("listbox");
    const row = (name: string) => within(list).getByRole("option", { name });

    // It opens on the one chosen, which is where the arrows start.
    await waitFor(() => {
      expect(document.activeElement).toBe(row("Banana"));
    });
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(row("Blueberry"));
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(row("Cherry"));
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(row("Cherry"));
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(row("Apple"));
    await user.keyboard("{Enter}");

    expect(control()).toHaveTextContent("Apple");
    await choicesClosed();
  });

  it("goes to what is typed in the open list", async () => {
    const user = userEvent.setup();
    render(<Basket />);
    const list = await openChoices(user, control());

    await user.keyboard("blu");

    expect(within(list).getByRole("option", { name: "Blueberry" })).toHaveFocus();
    expect(control()).toHaveTextContent("Apple");
  });

  it("chooses what is typed on the control, without opening", async () => {
    const user = userEvent.setup();
    render(<Basket />);
    await user.tab();
    // The choices are there to be typed for once the control has had the focus for a moment.
    await waitFor(() => {
      expect(document.querySelectorAll("[role=option]")).toHaveLength(fruits.length);
    });

    await user.keyboard("ch");

    expect(control()).toHaveTextContent("Cherry");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("gives the focus back as it starts to close, so the next key goes to the page", async () => {
    const user = userEvent.setup();
    render(<Basket />);
    const list = await openChoices(user, control());
    await holdMotion();

    await user.click(within(list).getByRole("option", { name: "Cherry" }));

    const closing = await moveOf(list);
    expect(control()).toHaveFocus();
    expect(list).toHaveAttribute("inert");
    await user.tab();
    expect(screen.getByRole("button", { name: "Next" })).toHaveFocus();
    closing.end();
    await choicesClosed();
    expect(screen.getByRole("button", { name: "Next" })).toHaveFocus();
  });

  it("leaves the focus alone when it passes over the control", async () => {
    const user = userEvent.setup();
    render(<Basket />);

    control().focus();
    control().blur();
    await waitFor(() => {
      expect(document.querySelectorAll("[role=option]")).toHaveLength(fruits.length);
    });

    expect(document.body).toHaveFocus();
    await user.tab();
    expect(control()).toHaveFocus();
  });

  it("closes with Esc and keeps what was chosen, and leaves the dialog it is in open", async () => {
    const user = userEvent.setup();
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Shopping</DialogTitle>
          <DialogDescription>What to buy.</DialogDescription>
          <Basket />
        </DialogContent>
      </Dialog>,
    );
    const dialog = await screen.findByRole("dialog");
    await animationsDone(dialog);
    await openChoices(user, control());

    await user.keyboard("{ArrowDown}{Escape}");

    await choicesClosed();
    expect(control()).toHaveTextContent("Apple");
    expect(control()).toHaveFocus();
    expect(dialog).toBeVisible();
    expect(dialog).not.toHaveAttribute("data-ending-style");
  });

  it("looks like the app's menus", async () => {
    const user = userEvent.setup();
    render(
      <>
        <Basket />
        <DropdownMenu>
          <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuRadioGroup value="apple">
              <DropdownMenuRadioItem value="apple">Apple</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </>,
    );
    const looks = [
      "backgroundColor",
      "borderRadius",
      "boxShadow",
      "color",
      "fontSize",
      "height",
      "outlineStyle",
      "padding",
    ] as const;
    const lookOf = (element: HTMLElement) => {
      const style = getComputedStyle(element);
      return Object.fromEntries(looks.map((look) => [look, style[look]]));
    };

    const menu = await openMenu(user, "Menu");
    await user.keyboard("{ArrowDown}");
    const row = screen.getByRole("menuitemradio", { name: "Apple" });
    expect(row).toHaveAttribute("data-highlighted");
    const { height: _, ...menuLook } = lookOf(menu);
    const rowLook = lookOf(row);
    await user.keyboard("{Escape}");
    await menuClosed();

    const list = await openChoices(user, control());
    expect(lookOf(list)).toMatchObject(menuLook);
    expect(lookOf(screen.getByRole("option", { name: "Apple" }))).toEqual(rowLook);
  });

  it("is as wide as its control at least, and stays in the window with a long list", async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 80 }, (_, at) => ({
      value: `${at}`,
      label: `Choice ${at}`,
    }));
    render(<Select label="Number" options={many} value="60" onChoose={() => {}} />);
    const number = screen.getByRole("combobox", { name: "Number" });

    const list = await openChoices(user, number);

    const box = list.getBoundingClientRect();
    expect(box.width).toBeGreaterThanOrEqual(number.getBoundingClientRect().width);
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.bottom).toBeLessThanOrEqual(window.innerHeight);
    // It opens where the one chosen is.
    const chosen = within(list).getByRole("option", { name: "Choice 60" }).getBoundingClientRect();
    expect(chosen.top).toBeGreaterThanOrEqual(box.top);
    expect(chosen.bottom).toBeLessThanOrEqual(box.bottom);
  });

  it("cuts off a name that is too long for it, instead of growing out of its dialog", async () => {
    const name = `C:/${"a-folder-with-a-long-name/".repeat(8)}`;
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Install</DialogTitle>
          <DialogDescription>Where to.</DialogDescription>
          <Select
            label="Project"
            options={[{ value: "a", label: name }]}
            value="a"
            onChoose={() => {}}
          />
        </DialogContent>
      </Dialog>,
    );
    const dialog = await screen.findByRole("dialog");
    await animationsDone(dialog);

    const project = screen.getByRole("combobox", { name: "Project" });
    expect(project).toHaveTextContent(name);
    expect(project.getBoundingClientRect().right).toBeLessThan(
      dialog.getBoundingClientRect().right,
    );
  });

  it("has no accessibility violations, closed and open", async () => {
    const user = userEvent.setup();
    render(<Basket />);
    await expectNoAccessibilityViolations(document.body);

    await openChoices(user, control());

    await expectNoAccessibilityViolations(document.body);
  });
});
