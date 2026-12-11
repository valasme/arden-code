import { render, screen } from "@testing-library/react";

import type { AppError } from "@/ipc/bindings";
import { toAppError } from "@/lib/errors";

import { ErrorNote } from "./ErrorNote";

describe("ErrorNote", () => {
  it("says what happened and what to do, in the words for the code", () => {
    const error: AppError = {
      code: "ARD-SET-001",
      messageKey: "errors.ARD-SET-001",
      details: null,
    };

    render(<ErrorNote error={error} />);

    expect(screen.getByRole("alert")).toHaveTextContent("ARD-SET-001");
    expect(screen.queryByText(/^errors\./)).toBeNull();
  });

  it("uses the generic words for a code this version has none for, never the raw key", () => {
    // A newer Rust can send a code this UI does not know yet.
    const error = toAppError(
      JSON.stringify({ code: "ARD-NEW-999", messageKey: "errors.ARD-NEW-999", details: null }),
    );

    render(<ErrorNote error={error} />);

    expect(screen.getByText("Something unexpected went wrong inside Arden Code.")).toBeVisible();
    expect(
      screen.getByText("Try again. If it keeps happening, copy the details and report it."),
    ).toBeVisible();
    expect(screen.queryByText(/errors\./)).toBeNull();
    expect(screen.getByText("ARD-NEW-999")).toBeVisible();
  });
});
