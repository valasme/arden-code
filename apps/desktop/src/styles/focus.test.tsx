import { render, screen } from "@testing-library/react";
import { cdp, userEvent as pointer } from "vitest/browser";
import userEvent from "@testing-library/user-event";

import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { RadioGroup, RadioGroupButton } from "@/components/ui/radio-group";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Select } from "@/components/ui/select";
import { MessageBoxList } from "@/features/sessions/MessageBoxList";
import { animationsDone } from "@/test/animations";
import { openChoices } from "@/test/choices";
import { contrastOn, drawn, inTheme, over, surface } from "@/test/colors";
import { followFocusSource } from "@/test/outline";

import "@/styles/global.css";

const nothing = () => {};

const outlineOf = (element: Element) => getComputedStyle(element).outlineStyle;

/** The theme's highlight color, as the browser draws it. */
const highlight = () => {
  const sample = document.createElement("span");
  sample.style.color = "Highlight";
  document.body.append(sample);
  const { color } = getComputedStyle(sample);
  sample.remove();
  return color;
};

/**
 * Focus shows for the keyboard only (plan section 7.4, #209): what moved the focus last, not the
 * engine's own guess, decides. The engine guesses "keyboard" for a text field focused by a click and
 * for one focused at launch, and carries that guess into a menu.
 */
describe("the focus outline", () => {
  beforeEach(followFocusSource);

  it("shows when the keyboard moves the focus", async () => {
    const user = userEvent.setup();
    render(<button type="button">Plain</button>);

    await user.tab();

    expect(screen.getByRole("button", { name: "Plain" })).toHaveFocus();
    expect(outlineOf(screen.getByRole("button", { name: "Plain" }))).toBe("solid");
  });

  it("shows round a slider's thumb, a switch and a chosen option when the keyboard reaches them", async () => {
    const user = userEvent.setup();
    render(
      <>
        <Slider aria-label="Zoom" defaultValue={[50]} />
        <Switch aria-label="Sound" />
        <RadioGroup aria-label="Theme" defaultValue="light">
          <RadioGroupButton value="light">Light</RadioGroupButton>
        </RadioGroup>
      </>,
    );
    const thumb = document.querySelector("[data-slot=slider-thumb]");
    if (!thumb) throw new Error("the slider has no thumb");
    await screen.findByRole("slider", { name: "Zoom" });

    await user.tab();
    expect(screen.getByRole("slider", { name: "Zoom" })).toHaveFocus();
    expect(outlineOf(thumb)).toBe("solid");
    await user.tab();
    expect(outlineOf(thumb)).toBe("none");
    expect(outlineOf(screen.getByRole("switch", { name: "Sound" }))).toBe("solid");
    await user.tab();
    expect(outlineOf(screen.getByRole("radio", { name: "Light" }))).toBe("solid");
  });

  it("does not show round a slider's thumb that a click moved", async () => {
    render(<Slider aria-label="Zoom" defaultValue={[50]} />);
    const thumb = document.querySelector("[data-slot=slider-thumb]");
    if (!thumb) throw new Error("the slider has no thumb");

    await pointer.click(thumb);

    expect(screen.getByRole("slider", { name: "Zoom" })).toHaveFocus();
    expect(outlineOf(thumb)).toBe("none");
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
          <DropdownMenuItem onChoose={nothing}>Claude</DropdownMenuItem>
          <DropdownMenuItem onChoose={nothing}>Demo agent</DropdownMenuItem>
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

  it.each(["light", "dark"] as const)(
    "stands out 3:1 from the page, and a highlighted menu row's text 4.5:1 from its fill, in the %s theme (#290)",
    async (theme) => {
      inTheme(theme);
      const user = userEvent.setup();
      render(
        <DropdownMenu>
          <DropdownMenuTrigger>Agent</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuItem onChoose={nothing}>Claude</DropdownMenuItem>
            <DropdownMenuItem onChoose={nothing}>Demo agent</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>,
      );

      await user.tab();
      const trigger = screen.getByRole("button", { name: "Agent" });
      const ring = getComputedStyle(trigger).outlineColor;
      expect(contrastOn(ring, surface("background")), "the outline").toBeGreaterThanOrEqual(3);

      await user.keyboard("{Enter}");
      await animationsDone(await screen.findByRole("menu"));
      const row = screen.getByRole("menuitem", { name: "Claude" });
      expect(row).toHaveFocus();
      // The row's fill, drawn over the menu it is in.
      const fill = over(drawn(getComputedStyle(row).backgroundColor), surface("popover"));
      const onFill = contrastOn(getComputedStyle(row).color, fill);
      expect(onFill, "the row's text on its highlight").toBeGreaterThanOrEqual(4.5);
    },
  );
});

/**
 * A Windows contrast theme draws no fills, so the row the keyboard is on shows an outline in the
 * theme's highlight color (#290). The rest are emulated in a real menu by the visual suite; this is
 * the message box's own list, which no menu library marks.
 */
describe("in a contrast theme", () => {
  beforeEach(async () => {
    await cdp().send("Emulation.setEmulatedMedia", {
      features: [{ name: "forced-colors", value: "active" }],
    });
  });
  afterEach(async () => {
    await cdp().send("Emulation.setEmulatedMedia", { features: [] });
  });

  it("the command palette's current row has the highlight outline, and the others none (#404)", () => {
    render(
      <Command search="" onSearchChange={() => {}}>
        <CommandInput placeholder="Search" />
        <CommandList label="Commands">
          <CommandItem value="a" onChoose={() => {}}>
            Settings
          </CommandItem>
          <CommandItem value="b" onChoose={() => {}}>
            New session
          </CommandItem>
        </CommandList>
      </Command>,
    );

    const [first, second] = screen.getAllByRole("option");
    expect(getComputedStyle(first!).outlineColor).toBe(highlight());
    expect(outlineOf(first!)).toBe("solid");
    expect(outlineOf(second!)).toBe("none");
  });

  it("so has the row of a list of choices the keyboard is on (#404)", async () => {
    const user = userEvent.setup();
    const options = [
      { value: "a", label: "Newest first" },
      { value: "b", label: "Oldest first" },
    ];
    render(<Select label="Order" options={options} value="a" onChoose={() => {}} />);
    await openChoices(user, screen.getByRole("combobox", { name: "Order" }));

    await user.keyboard("{ArrowDown}");

    const [first, second] = screen.getAllByRole("option");
    expect(second).toHaveFocus();
    expect(getComputedStyle(second!).outlineColor).toBe(highlight());
    expect(outlineOf(second!)).toBe("solid");
    expect(outlineOf(first!)).toBe("none");
    // The one chosen is underlined, as in a menu.
    expect(getComputedStyle(first!).textDecorationLine).toBe("underline");
    expect(getComputedStyle(second!).textDecorationLine).toBe("none");
  });

  it("the message box list's active option has the highlight outline, and the others none", () => {
    render(
      <MessageBoxList
        id="list"
        label="Commands"
        none="No commands"
        options={[
          { key: "a", content: "/compact" },
          { key: "b", content: "/review" },
        ]}
        active={1}
        onTake={() => {}}
        onHover={() => {}}
      />,
    );
    const [first, second] = screen.getAllByRole("option");
    expect(getComputedStyle(second!).outlineColor).toBe(highlight());
    expect(outlineOf(second!)).toBe("solid");
    expect(outlineOf(first!)).toBe("none");
  });
});
