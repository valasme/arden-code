import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { PermissionMode } from "@/ipc/bindings";
import { openMenu } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";

import { nextPermissionMode, PermissionModeMenu } from "./PermissionModeMenu";

import "@/styles/global.css";

function renderMenu(mode: PermissionMode, bypassAllowed = false) {
  const chosen: PermissionMode[] = [];
  const view = render(
    <PermissionModeMenu
      mode={mode}
      bypassAllowed={bypassAllowed}
      onChoose={(next) => {
        chosen.push(next);
      }}
    />,
  );
  return { chosen, ...view };
}

/** Five steps through the modes from Manual. */
function through(allowed: boolean) {
  const seen: PermissionMode[] = ["manual"];
  for (let step = 0; step < 5; step += 1) {
    seen.push(nextPermissionMode(seen.at(-1) ?? "manual", allowed));
  }
  return seen;
}

describe("nextPermissionMode", () => {
  it("moves through the modes in order, Bypass permissions only when allowed", () => {
    expect(through(false)).toEqual([
      "manual",
      "acceptEdits",
      "plan",
      "auto",
      "manual",
      "acceptEdits",
    ]);
    expect(through(true)).toEqual([
      "manual",
      "acceptEdits",
      "plan",
      "auto",
      "bypassPermissions",
      "manual",
    ]);
    expect(nextPermissionMode("bypassPermissions", false)).toBe("manual");
  });
});

describe("PermissionModeMenu", () => {
  it("says a new mode politely, and nothing when it first shows", () => {
    const { rerender } = render(<PermissionModeMenu mode="manual" onChoose={() => undefined} />);
    const said = document.querySelector("output[aria-live=polite]");
    expect(said).toHaveTextContent("");

    rerender(<PermissionModeMenu mode="plan" onChoose={() => undefined} />);

    expect(said).toHaveTextContent("Permission mode: Plan");
  });

  it("lists the five modes in order, each saying what it does, and answers the pick", async () => {
    const user = userEvent.setup();
    const { chosen } = renderMenu("manual");

    const menu = await openMenu(user, "Permission mode: Manual");
    expect(within(menu).getByText("Permission mode")).toBeVisible();
    const items = within(menu).getAllByRole("menuitemradio");
    expect(items.map((item) => item.querySelector("[data-name]")?.textContent)).toEqual([
      "Manual",
      "Accept edits",
      "Plan",
      "Auto",
      "Bypass permissions",
    ]);
    expect(items[0]).toHaveTextContent("Asks before it edits files or runs commands");
    expect(items[0]).toBeChecked();
    await user.click(within(menu).getByRole("menuitemradio", { name: /^Plan/ }));

    expect(chosen).toEqual(["plan"]);
  });

  it("chooses a mode by its digit while the menu is open", async () => {
    const user = userEvent.setup();
    const { chosen } = renderMenu("manual");

    const menu = await openMenu(user, "Permission mode: Manual");
    expect(within(menu).getByRole("menuitemradio", { name: /^Auto/ })).toHaveTextContent("4");
    await user.keyboard("2");

    expect(chosen).toEqual(["acceptEdits"]);
    await waitFor(() => {
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    });
  });

  it("takes a digit typed before the menu has the focus", async () => {
    const { chosen } = renderMenu("plan");
    const button = screen.getByRole("button", { name: "Permission mode: Plan" });
    fireEvent.mouseDown(button);
    await waitFor(() => {
      expect(button).toHaveAttribute("aria-expanded", "true");
    });
    // The menu takes the focus a frame after it opens: until then, the button has the keys.
    fireEvent.keyDown(button, { key: "2", code: "Digit2" });

    expect(chosen).toEqual(["acceptEdits"]);
    await waitFor(() => {
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    });
  });

  it("does nothing with a digit on the button while the menu is closed", () => {
    const { chosen } = renderMenu("plan");
    const button = screen.getByRole("button", { name: "Permission mode: Plan" });
    fireEvent.keyDown(button, { key: "2", code: "Digit2" });

    expect(chosen).toEqual([]);
  });

  it.each([["{Control>}2{/Control}"], ["{Alt>}2{/Alt}"], ["{Shift>}2{/Shift}"]])(
    "leaves the mode alone when a digit comes with a modifier: %s (#307)",
    async (keys) => {
      const user = userEvent.setup();
      const { chosen } = renderMenu("manual");
      await openMenu(user, "Permission mode: Manual");

      await user.keyboard(keys);

      expect(chosen).toEqual([]);
      expect(screen.getByRole("menu")).toBeInTheDocument();
    },
  );

  it("leaves the mode alone when a digit is part of a character being composed (#307)", async () => {
    const user = userEvent.setup();
    const { chosen } = renderMenu("manual");
    const menu = await openMenu(user, "Permission mode: Manual");

    fireEvent.keyDown(menu, { key: "2", code: "Digit2", isComposing: true });

    expect(chosen).toEqual([]);
  });

  it("lists Bypass permissions as unavailable until Settings allows it", async () => {
    const user = userEvent.setup();
    const { chosen } = renderMenu("plan");

    const menu = await openMenu(user, "Permission mode: Plan");
    const bypass = within(menu).getByRole("menuitemradio", { name: /^Bypass permissions/ });
    expect(bypass).toHaveAttribute("aria-disabled", "true");
    expect(bypass).toHaveTextContent("Turn on in Settings → Agents");
    await user.keyboard("5");

    expect(chosen).toEqual([]);
  });

  it("offers Bypass permissions once Settings allows it, saying it never asks", async () => {
    const user = userEvent.setup();
    const { chosen } = renderMenu("manual", true);

    const menu = await openMenu(user, "Permission mode: Manual");
    const bypass = within(menu).getByRole("menuitemradio", { name: /^Bypass permissions/ });
    expect(bypass).not.toHaveAttribute("aria-disabled");
    expect(bypass).toHaveTextContent("Runs every action without asking");
    await user.keyboard("5");

    expect(chosen).toEqual(["bypassPermissions"]);
  });

  it("takes the destructive color while the session is in Bypass permissions", () => {
    renderMenu("bypassPermissions", true);
    const destructive = document.createElement("span");
    destructive.className = "text-destructive";
    document.body.append(destructive);

    const button = screen.getByRole("button", { name: "Permission mode: Bypass permissions" });
    expect(getComputedStyle(button).color).toBe(getComputedStyle(destructive).color);
    destructive.remove();
  });

  it("names the mode the session is in, and has no accessibility violations, closed or open", async () => {
    const user = userEvent.setup();
    const { container } = renderMenu("acceptEdits");

    await expectNoAccessibilityViolations(container);
    await expectNoAccessibilityViolations(await openMenu(user, "Permission mode: Accept edits"));
  });
});
