import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import type { Session } from "@/ipc/bindings";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

/** A session whose second turn could not be read from the file, as Rust sends it (ADR 0085). */
function withUnreadableTurn(): Session {
  return {
    ...sessionNamed("s1", "Fix the build"),
    turns: [
      {
        id: "turn-1",
        prompt: "Fix the build",
        origin: { kind: "message" },
        startedAt: "2026-10-02T09:30:00Z",
        status: "done",
        canRewind: false,
        items: [{ type: "text", id: "text-1", text: "Done." }],
      },
      {
        id: "turn-2",
        prompt: "And the tests",
        origin: { kind: "message" },
        startedAt: "",
        status: "failed",
        canRewind: false,
        items: [
          {
            type: "error",
            id: "turn-2-unreadable",
            message: "the saved turn turn-2 could not be read: not a list",
            code: "ARD-AGT-040",
          },
        ],
      },
    ],
  };
}

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("A turn that could not be read (F-273, ADR 0101)", () => {
  it("can be saved as it is in the sessions file, to keep or report", async () => {
    const user = userEvent.setup();
    const rust = startSessionsRust({ sessions: [withUnreadableTurn()] });
    render(<App history={createMemoryHistory({ initialEntries: ["/session/s1"] })} />);

    expect(await screen.findByText("This turn could not be read.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Save the turn as it is…" }));

    expect(
      await screen.findByText(String.raw`The turn was saved to C:\Reports\arden-code-turn.json.`),
    ).toBeInTheDocument();
    expect(rust.calls.filter(({ command }) => command === "save_unreadable_turn")).toEqual([
      { command: "save_unreadable_turn", payload: { sessionId: "s1", turnId: "turn-2" } },
    ]);
    // A turn that was read has no such button.
    expect(screen.getAllByRole("button", { name: "Save the turn as it is…" })).toHaveLength(1);
  });
});
