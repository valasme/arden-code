import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DirectionProvider } from "@base-ui/react/direction-provider";
import type { ReactNode } from "react";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

import { animationsDone, holdMotion, moveOf, type OverlayMove } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { betweenPixelsAt } from "@/test/wholePixels";

import "@/styles/global.css";

const root = document.documentElement;

afterEach(() => {
  root.removeAttribute("data-motion");
  root.removeAttribute("dir");
});

/** How long an element's transitions run, in milliseconds. */
function transitionMs(element: Element) {
  const durations = getComputedStyle(element).transitionDuration.split(",");
  return Math.max(...durations.map((duration) => Number.parseFloat(duration) * 1000));
}

const RightToLeft = ({ children }: { children: ReactNode }) => (
  <DirectionProvider direction="rtl">{children}</DirectionProvider>
);

/** Where an overlay starts: 0.25rem (4px) back toward what it opened from. */
function startFor(element: Element) {
  const side = element.getAttribute("data-side");
  const offsets: Record<string, { x: number; y: number }> = {
    bottom: { x: 0, y: -4 },
    top: { x: 0, y: 4 },
    left: { x: 4, y: 0 },
    right: { x: -4, y: 0 },
    "inline-end": { x: root.dir === "rtl" ? 4 : -4, y: 0 },
  };
  const offset = side ? offsets[side] : undefined;
  if (!offset) throw new Error(`the overlay opened on no side (${side})`);
  return offset;
}

function slot(name: string) {
  const element = document.querySelector(`[data-slot=${name}]`);
  if (!element) throw new Error(`nothing is drawn as ${name}`);
  return element;
}

const dialog = (open: boolean) => (
  <Dialog open={open}>
    <DialogContent>
      <DialogTitle>Reset settings?</DialogTitle>
      <DialogDescription>Every setting goes back to its default.</DialogDescription>
    </DialogContent>
  </Dialog>
);

const confirmation = (open: boolean) => (
  <ConfirmDialog
    open={open}
    onOpenChange={() => {}}
    title="Delete the session?"
    description="It cannot be brought back."
    confirmLabel="Delete"
    onConfirm={() => {}}
  />
);

const menu = (open: boolean, subOpen = false) => (
  <DropdownMenu open={open}>
    <DropdownMenuTrigger>Session actions</DropdownMenuTrigger>
    <DropdownMenuContent>
      <DropdownMenuItem onChoose={() => {}}>Rename</DropdownMenuItem>
      <DropdownMenuSub open={subOpen}>
        <DropdownMenuSubTrigger>Move to</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <DropdownMenuItem onChoose={() => {}}>Playground</DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </DropdownMenuContent>
  </DropdownMenu>
);

const popover = (open: boolean) => (
  <Popover open={open}>
    <PopoverTrigger>Context window</PopoverTrigger>
    <PopoverContent>42% of the context window is used.</PopoverContent>
  </Popover>
);

const tooltip = (
  <TooltipProvider>
    <Tooltip>
      <TooltipTrigger>New session</TooltipTrigger>
      <TooltipContent>Ctrl+N</TooltipContent>
    </Tooltip>
  </TooltipProvider>
);

describe("An overlay", () => {
  it.each([
    ["a dialog", "dialog", dialog],
    ["a confirmation", "alertdialog", confirmation],
  ] as const)("does not move with reduced motion: %s and its scrim", async (_, role, overlay) => {
    root.dataset["motion"] = "reduce";
    render(overlay(true));
    await screen.findByRole(role);

    expect(transitionMs(slot("dialog-content"))).toBeLessThan(1);
    expect(transitionMs(slot("dialog-overlay"))).toBeLessThan(1);
    await animationsDone(document.body);
    await expectNoAccessibilityViolations(document.body);
  });

  it.each([
    ["a menu", "dropdown-menu-content", menu(true)],
    ["a submenu", "dropdown-menu-sub-content", menu(true, true)],
    ["a popover", "popover-content", popover(true)],
  ])("does not move with reduced motion: %s", async (_, name, overlay) => {
    root.dataset["motion"] = "reduce";
    render(overlay);

    const content = await waitFor(() => slot(name));

    expect(transitionMs(content)).toBeLessThan(1);
  });

  it("does not move with reduced motion: a tooltip", async () => {
    root.dataset["motion"] = "reduce";
    const user = userEvent.setup();
    render(tooltip);

    await user.hover(screen.getByRole("button", { name: "New session" }));
    await screen.findByRole("tooltip");

    expect(transitionMs(slot("tooltip-content"))).toBeLessThan(1);
  });
});

/** An opening in 160 ms on Fluent 2's decelerate-mid curve, from transparent at `start`. */
function expectOpens(move: OverlayMove, start: { x: number; y: number; scale: number }) {
  expect(move.duration).toBe(160);
  expect(move.curve).toBe("cubic-bezier(0, 0, 0, 1)");
  expect(move.at(0)).toEqual({ ...start, opacity: 0 });
}

/** A closing in 120 ms on Fluent 2's accelerate-min curve, as a fade: nothing moves or changes size. */
function expectFadesOut(move: OverlayMove) {
  expect(move.duration).toBe(120);
  expect(move.curve).toBe("cubic-bezier(0.8, 0, 0.78, 1)");
  const closing = move.at(60);
  expect(closing).toMatchObject({ x: 0, y: 0, scale: 1 });
  expect(closing.opacity).toBeGreaterThan(0);
  expect(closing.opacity).toBeLessThan(1);
}

describe("Where an overlay rests (#437)", () => {
  it.each([
    ["a dialog", "dialog-content", dialog(true)],
    ["a confirmation", "dialog-content", confirmation(true)],
    ["a menu", "dropdown-menu-content", menu(true)],
    ["a submenu", "dropdown-menu-sub-content", menu(true, true)],
    ["a popover", "popover-content", popover(true)],
  ])("%s is on whole pixels, at any zoom and in any window", async (_, name, overlay) => {
    render(overlay);
    await waitFor(() => slot(name));
    await animationsDone(document.body);

    expect(await betweenPixelsAt(() => slot(name))).toEqual([]);
  });

  it("a tooltip is on whole pixels, at any zoom and in any window", async () => {
    render(tooltip);
    await userEvent.hover(screen.getByRole("button", { name: "New session" }));
    await animationsDone(await screen.findByRole("tooltip"));

    expect(await betweenPixelsAt(() => slot("tooltip-content"))).toEqual([]);
  });

  it.each([
    ["a dialog", dialog(true)],
    ["a confirmation", confirmation(true)],
  ])("%s is in the middle of the window", async (_, overlay) => {
    render(overlay);
    const box = (await waitFor(() => slot("dialog-content"))).getBoundingClientRect();

    expect(box.left).toBeCloseTo(innerWidth - box.right, 0);
    expect(box.top).toBeCloseTo(innerHeight - box.bottom, 0);
  });
});

describe("How an overlay moves", () => {
  it.each([
    ["a menu", "dropdown-menu-content", menu(false), menu(true)],
    ["a submenu", "dropdown-menu-sub-content", menu(true, false), menu(true, true)],
    ["a popover", "popover-content", popover(false), popover(true)],
  ])(
    "%s slides in from its side as it fades in, and only fades out",
    async (_, name, closed, open) => {
      await holdMotion();
      const { rerender } = render(closed);
      rerender(open);
      const content = await waitFor(() => slot(name));

      const opening = await moveOf(content);
      expectOpens(opening, { ...startFor(content), scale: 1 });
      opening.end();
      rerender(closed);
      expectFadesOut(await moveOf(content));
    },
  );

  it("a submenu slides in from the right in a language read right to left", async () => {
    root.dir = "rtl";
    const { rerender } = render(menu(true, false), { wrapper: RightToLeft });
    // A menu that is not in its place yet has no side its submenu fits on.
    await animationsDone(await screen.findByRole("menu"));
    await holdMotion();
    rerender(menu(true, true));
    const content = await waitFor(() => slot("dropdown-menu-sub-content"));

    expectOpens(await moveOf(content), { x: 4, y: 0, scale: 1 });
  });

  it("a tooltip slides in from its side as it fades in, and only fades out", async () => {
    await holdMotion();
    const user = userEvent.setup();
    render(tooltip);
    await user.hover(screen.getByRole("button", { name: "New session" }));
    await screen.findByRole("tooltip");
    const content = slot("tooltip-content");

    const opening = await moveOf(content);
    expectOpens(opening, { ...startFor(content), scale: 1 });
    opening.end();
    await user.unhover(screen.getByRole("button", { name: "New session" }));
    expectFadesOut(await moveOf(content));
  });

  it("a tooltip opened again at once, with no delay, opens as the first did", async () => {
    const user = userEvent.setup();
    render(tooltip);
    const trigger = screen.getByRole("button", { name: "New session" });
    await user.hover(trigger);
    await screen.findByRole("tooltip");
    await user.unhover(trigger);
    await waitFor(() => {
      expect(screen.queryByRole("tooltip")).toBeNull();
    });
    await holdMotion();
    await user.hover(trigger);
    await screen.findByRole("tooltip");
    const content = slot("tooltip-content");

    expectOpens(await moveOf(content), { ...startFor(content), scale: 1 });
  });
});

describe.each([
  ["a dialog", "dialog", dialog],
  ["a confirmation", "alertdialog", confirmation],
] as const)("How %s moves", (_, role, overlay) => {
  it("settles from 98% as it fades in over a fading scrim, and only fades out", async () => {
    await holdMotion();
    const { rerender } = render(overlay(true));
    await screen.findByRole(role);
    const parts = [slot("dialog-content"), slot("dialog-overlay")] as const;

    const [content, scrim] = [await moveOf(parts[0]), await moveOf(parts[1])];
    expectOpens(content, { x: 0, y: 0, scale: 0.98 });
    expectOpens(scrim, { x: 0, y: 0, scale: 1 });
    content.end();
    scrim.end();
    rerender(overlay(false));
    for (const move of await Promise.all(parts.map(moveOf))) expectFadesOut(move);
  });
});

describe("An overlay that is closed while it opens", () => {
  it.each([
    ["a dialog", ["dialog-content", "dialog-overlay"], dialog],
    ["a confirmation", ["dialog-content", "dialog-overlay"], confirmation],
    ["a menu", ["dropdown-menu-content"], (open: boolean) => menu(open)],
    ["a popover", ["popover-content"], popover],
  ])("turns around where it is: %s", async (_, names, overlay) => {
    await holdMotion();
    const { rerender } = render(overlay(false));
    rerender(overlay(true));
    const parts = await waitFor(() => names.map(slot));
    const reached = (await Promise.all(parts.map(moveOf))).map((move) => move.at(10).opacity);
    for (const opacity of reached) {
      expect(opacity).toBeGreaterThan(0);
      expect(opacity).toBeLessThan(1);
    }

    rerender(overlay(false));

    for (const [index, part] of parts.entries()) {
      expect(part).toHaveAttribute("data-ending-style");
      // It keeps settling into its place meanwhile: only the fade turns around.
      const fade = part
        .getAnimations()
        .find((each) => each instanceof CSSTransition && each.transitionProperty === "opacity");
      if (!fade) throw new Error("it does not fade");
      fade.pause();
      fade.currentTime = 0;
      expect(Number(getComputedStyle(part).opacity)).toBeCloseTo(reached[index] ?? 0, 2);
      fade.finish();
      expect(getComputedStyle(part).opacity).toBe("0");
    }
  });
});
