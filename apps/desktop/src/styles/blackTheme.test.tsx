import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { cdp } from "vitest/browser";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { paintTheme } from "@/lib/theme";
import { inTheme, tokenColor } from "@/test/colors";

import "@/styles/global.css";

/** The border color, as the browser writes it in a style it has worked out. */
function borderColor(): string {
  const probe = document.createElement("span");
  probe.style.color = "var(--border)";
  document.body.append(probe);
  const { color } = getComputedStyle(probe);
  probe.remove();
  return color;
}

/** Waits until the focus is in `popup`: on it, when nothing in it takes the focus. */
function focusArrivesIn(popup: Element) {
  return waitFor(() => {
    expect(popup.contains(document.activeElement)).toBe(true);
  });
}

// Each of them is as black as the page behind it, where a shadow does not show.
describe("what opens over the page in the Black theme (#406)", () => {
  beforeEach(() => {
    inTheme("black");
  });

  it("draws the edge of a menu in the border color", async () => {
    const user = userEvent.setup();
    render(
      <DropdownMenu>
        <DropdownMenuTrigger>Agent</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onChoose={() => {}}>Claude</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    await user.click(screen.getByRole("button", { name: "Agent" }));

    const menu = await screen.findByRole("menu");
    await focusArrivesIn(menu);
    expect(getComputedStyle(menu).boxShadow).toContain(borderColor());
  });

  it("draws the edge of a popover in the border color", async () => {
    const user = userEvent.setup();
    render(
      <Popover>
        <PopoverTrigger>Usage</PopoverTrigger>
        <PopoverContent aria-label="Usage">Half of it is left.</PopoverContent>
      </Popover>,
    );

    await user.click(screen.getByRole("button", { name: "Usage" }));

    const popover = await screen.findByRole("dialog", { name: "Usage" });
    await focusArrivesIn(popover);
    expect(getComputedStyle(popover).boxShadow).toContain(borderColor());
  });

  it("draws the edge of a dialog in the border color", async () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Rename the session</DialogTitle>
          <DialogDescription>It keeps its messages.</DialogDescription>
        </DialogContent>
      </Dialog>,
    );

    const dialog = await screen.findByRole("dialog", { name: "Rename the session" });
    await focusArrivesIn(dialog);
    expect(getComputedStyle(dialog).boxShadow).toContain(borderColor());
  });
});

describe("the Black theme in a contrast theme (#406)", () => {
  beforeEach(async () => {
    await cdp().send("Emulation.setEmulatedMedia", {
      features: [{ name: "forced-colors", value: "active" }],
    });
  });
  afterEach(async () => {
    await cdp().send("Emulation.setEmulatedMedia", { features: [] });
  });

  it.each(["background", "card", "popover", "sidebar", "accent", "border", "sidebar-border"])(
    "leaves %s to the contrast theme, as Dark does",
    (token) => {
      inTheme("dark");
      const inDark = tokenColor(token);

      paintTheme("black");

      expect(tokenColor(token)).toEqual(inDark);
    },
  );
});
