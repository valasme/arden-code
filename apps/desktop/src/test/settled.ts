import { act } from "@testing-library/react";

/**
 * Lets what is already under way come to its end: every promise already resolved runs its
 * callbacks, and React draws what they changed. A task runs only after every microtask queued
 * before it, so this waits for that boundary, not for a length of time. Await what starts the work
 * first (the command being called, the query having its answer), then this, then assert that
 * something did not happen.
 */
export async function settled(): Promise<void> {
  await act(
    () =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      }),
  );
}
