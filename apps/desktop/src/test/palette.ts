import { screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";

import { animationsDone } from "./animations";

/**
 * Opens the command palette with its shortcut, ready to type in and to be seen. Its search line gets
 * the focus a frame after the palette is there: on a busy machine, what a test types before that is
 * lost. Nothing in it counts as visible at the start of its fade, when it is fully see-through.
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
