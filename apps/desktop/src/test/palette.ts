import { screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";

import { animationsDone } from "./animations";

/**
 * Opens the command palette with its shortcut, ready to type in and to be seen: its search line has
 * the focus, and it has faded in. Nothing in it counts as visible at the start of its fade, when it
 * is fully see-through.
 */
export async function openPalette(user: UserEvent): Promise<HTMLElement> {
  await user.keyboard("{Control>}k{/Control}");
  const palette = await screen.findByRole("dialog", { name: "Command palette" });
  await waitFor(() => {
    expect(within(palette).getByRole("combobox")).toHaveFocus();
  });
  await animationsDone(palette);
  return palette;
}
