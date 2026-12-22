import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";

import type { AppError } from "@/ipc/bindings";
import { toAppError } from "@/lib/errors";
import { opening } from "@/lib/motion";
import { animationsDone, holdMotion } from "@/test/animations";

import { ErrorNote } from "./ErrorNote";
import { ArrivesWhole, OpensInPlace } from "./OpensInPlace";

import "@/styles/global.css";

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

/** A tab with room between its parts, and `note` over the last of them. */
const tab = (note: ReactNode) => (
  <div className="flex flex-col gap-6">
    <p>Over</p>
    {note}
    <p>Under</p>
  </div>
);
const under = () => screen.getByText("Under").getBoundingClientRect().top;
const moving = () => document.body.getAnimations({ subtree: true });

describe("An error note that comes into the page (ADR 0110)", () => {
  const error: AppError = { code: "ARD-SET-001", messageKey: "errors.ARD-SET-001", details: null };

  afterEach(() => {
    document.documentElement.removeAttribute("data-motion");
  });

  it("opens in place, so what is under it moves down with it, and is announced at once", async () => {
    const { rerender } = render(tab(null));
    const before = under();
    await holdMotion();

    rerender(tab(<ErrorNote error={error} className="py-2" />));

    expect(screen.getByRole("alert")).toHaveTextContent("ARD-SET-001");
    expect(under()).toBeCloseTo(before, 0);
    const [move] = moving();
    expect(move?.effect?.getComputedTiming().duration).toBe(opening.duration * 1000);
    move?.finish();
    expect(under()).toBeGreaterThan(before + 60);
    expect(screen.getByRole("alert").getBoundingClientRect().bottom).toBeLessThan(under());
  });

  it("is there at once when it comes with the page around it, and opens when it comes later", async () => {
    await holdMotion();
    const { rerender } = render(<ArrivesWhole>{tab(<ErrorNote error={error} />)}</ArrivesWhole>);
    expect(moving()).toEqual([]);

    rerender(<ArrivesWhole>{tab(null)}</ArrivesWhole>);
    rerender(<ArrivesWhole>{tab(<ErrorNote error={error} />)}</ArrivesWhole>);
    expect(moving()).toHaveLength(1);
  });

  it("opens together with what it comes with, such as a button to try again", async () => {
    const { rerender } = render(tab(null));
    const before = under();
    await holdMotion();

    rerender(
      tab(
        <OpensInPlace className="mb-4 flex flex-col gap-2">
          <ErrorNote error={error} />
          <button type="button">Try again</button>
        </OpensInPlace>,
      ),
    );

    expect(moving()).toHaveLength(1);
    expect(under()).toBeCloseTo(before, 0);
  });

  it("is there at once with reduced motion", async () => {
    document.documentElement.dataset["motion"] = "reduce";
    const { rerender } = render(tab(null));

    rerender(tab(<ErrorNote error={error} />));

    expect(moving()).toEqual([]);
    await animationsDone(document.body);
  });
});
