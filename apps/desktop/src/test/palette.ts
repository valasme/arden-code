import { screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";

/**
 * Opens the command palette with its shortcut, ready to type in. Its search line gets the focus a
 * frame after the palette is there: on a busy machine, what a test types before that is lost.
 */
export async function openPalette(user: UserEvent): Promise<HTMLElement> {
  await user.keyboard("{Control>}k{/Control}");
  const palette = await screen.findByRole("dialog", { name: "Command palette" });
  await waitFor(() => {
    expect(within(palette).getByRole("combobox")).toHaveFocus();
  });
  return palette;
}
