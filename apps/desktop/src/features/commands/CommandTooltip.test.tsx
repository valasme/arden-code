import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { onTestFinished } from "vitest";
import { userEvent as realInput } from "vitest/browser";

import { onlyClosedATooltip } from "@/components/ui/tooltip";
import { settled } from "@/test/settled";

import { CommandTooltip } from "./CommandTooltip";

import "@/styles/global.css";

function renderButtons() {
  return render(
    <div>
      <button type="button">Before</button>
      <CommandTooltip command="session.new">
        <button type="button">New session</button>
      </CommandTooltip>
    </div>,
  );
}

describe("CommandTooltip", () => {
  it("opens no tooltip when the app moves focus to its control after a click, as a closing dialog does", async () => {
    renderButtons();
    // A real click, through the browser: a click from a script would not count as the pointer's.
    await realInput.click(screen.getByRole("button", { name: "Before" }));

    act(() => {
      screen.getByRole("button", { name: "New session" }).focus();
    });
    // A tooltip opens on focus at once, with no delay: by now it would be open.
    await settled();

    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("shows on keyboard focus", async () => {
    renderButtons();
    screen.getByRole("button", { name: "Before" }).focus();

    await realInput.tab();

    expect(await screen.findByRole("tooltip")).toHaveTextContent("New session");
  });

  it("shows on hover after the delay, and hides when the pointer leaves", async () => {
    const user = userEvent.setup();
    renderButtons();

    await user.hover(screen.getByRole("button", { name: "New session" }));
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Ctrl+N");
    await user.unhover(screen.getByRole("button", { name: "New session" }));

    await waitFor(() => {
      expect(screen.queryByRole("tooltip")).toBeNull();
    });
  });

  it("closes with Escape", async () => {
    const user = userEvent.setup();
    renderButtons();
    await user.hover(screen.getByRole("button", { name: "New session" }));
    await screen.findByRole("tooltip");

    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(screen.queryByRole("tooltip")).toBeNull();
    });
  });

  it("describes its control while it shows, and leaves the control's own name alone", async () => {
    const user = userEvent.setup();
    renderButtons();
    const button = screen.getByRole("button", { name: "New session" });
    expect(button).not.toHaveAccessibleDescription();

    await user.hover(button);
    await screen.findByRole("tooltip");

    expect(button).toHaveAccessibleDescription("New session Ctrl+N");
    expect(button).toHaveAccessibleName("New session");
  });

  it("goes when its control is pressed, and stays away while the pointer rests there", async () => {
    renderButtons();
    const button = screen.getByRole("button", { name: "New session" });
    await realInput.hover(button);
    await screen.findByRole("tooltip");

    await realInput.click(button);

    await waitFor(() => {
      expect(screen.queryByRole("tooltip")).toBeNull();
    });
    await settled();
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("lets the Esc that closes it reach the rest of the app, marked as that and no more", async () => {
    const presses: boolean[] = [];
    const listen = (event: KeyboardEvent) => presses.push(onlyClosedATooltip(event));
    window.addEventListener("keydown", listen);
    onTestFinished(() => {
      window.removeEventListener("keydown", listen);
    });
    renderButtons();
    await realInput.hover(screen.getByRole("button", { name: "New session" }));
    await screen.findByRole("tooltip");

    await realInput.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("tooltip")).toBeNull();
    });
    await realInput.keyboard("{Escape}");

    expect(presses).toEqual([true, false]);
  });
});
