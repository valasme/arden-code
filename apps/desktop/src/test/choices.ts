import { screen, waitFor } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";

import { animationsDone } from "./animations";

/** Opens the list of choices of a `Select`, and waits until it has opened. */
export async function openChoices(user: UserEvent, control: Element): Promise<HTMLElement> {
  await user.click(control);
  const list = await screen.findByRole("listbox");
  await animationsDone(list);
  return list;
}

/** Waits until no list of choices is left, once its closing animation is over. */
export async function choicesClosed(): Promise<void> {
  await waitFor(() => {
    expect(screen.queryByRole("listbox")).toBeNull();
  });
}

/** Chooses `choice` from the list of a `Select`, with the pointer. */
export async function choose(user: UserEvent, control: Element, choice: string): Promise<void> {
  await openChoices(user, control);
  await user.click(screen.getByRole("option", { name: choice }));
  await choicesClosed();
}
