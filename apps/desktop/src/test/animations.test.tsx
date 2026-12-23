import { render, screen, waitFor } from "@testing-library/react";
import { domAnimation, LazyMotion } from "motion/react";
import * as m from "motion/react-m";
import { onTestFinished, vi } from "vitest";
import { cdp } from "vitest/browser";

import { animationsDone, catchDisclosureMoves, holdMotion } from "./animations";

import "@/styles/global.css";

describe("animationsDone", () => {
  it("waits for what is opening, and not for a spinner that turns until its work is done", async () => {
    render(
      <section aria-label="Plugins">
        <p>Opening</p>
        <output aria-label="Refreshing" className="animate-spin" />
      </section>,
    );
    const section = screen.getByRole("region", { name: "Plugins" });
    const opening = screen.getByText("Opening").animate({ opacity: [0, 1] }, 160);

    await animationsDone(section);

    expect(opening.playState, "the opening is over").toBe("finished");
    expect(
      screen.getByRole("status", { name: "Refreshing" }).getAnimations()[0]?.playState,
      "the spinner still turns",
    ).toBe("running");
  });
});

/** A test that runs into its limit as it does `stuck`, and one after it whose move still ends. */
function movesAfterOneThatIsStuck(where: string, stuck: () => Promise<unknown>) {
  describe(`sees its moves end when that one ran into its limit ${where}`, () => {
    let outOfTimeAt: number | undefined;

    it.fails("the one that runs into its limit", async ({ signal }) => {
      signal.addEventListener("abort", () => {
        outOfTimeAt = performance.now();
      });
      await stuck();
      expect.unreachable("it waits for longer than its limit");
    }, 200);

    it("the one after it", async () => {
      assert(outOfTimeAt !== undefined, "the one before ran into its limit");
      expect(performance.now() - outOfTimeAt, "held up by the one before").toBeLessThan(10_000);
      render(<p>Moving</p>);
      const move = screen.getByText("Moving").animate({ opacity: [0, 1] }, 200);
      await waitFor(() => {
        expect(move.playState).toBe("finished");
      });
    });
  });
}

/** From now on, the browser does what it is told about the clock, but the answer never comes. */
function clockAnswersNever() {
  const session = cdp();
  const send = session.send.bind(session);
  const spy = vi.spyOn(session, "send").mockImplementation(async (method, params) => {
    const answer = await send(method, params);
    return method === "Animation.setPlaybackRate" ? new Promise(() => {}) : answer;
  });
  onTestFinished(() => {
    spy.mockRestore();
  });
}

/**
 * A test that stops the clock must leave it running and on time for the tests after it, or their moves
 * do not end in time (#446). Each pair here is such a test and the one after it.
 */
describe("the test after one that stops the clock", () => {
  movesAfterOneThatIsStuck("in holdMotion, for the browser did not answer", async () => {
    clockAnswersNever();
    await holdMotion();
  });

  movesAfterOneThatIsStuck("in catchDisclosureMoves, for the browser did not answer", async () => {
    clockAnswersNever();
    await catchDisclosureMoves();
  });

  movesAfterOneThatIsStuck("as it waited for a move, and went on once it was over", async () => {
    render(<p style={{ animation: "spin 1s paused" }}>Stuck</p>);
    // Cleaning up the page after the test ends this wait.
    await animationsDone(screen.getByText("Stuck"));
    // Drawn by the next test.
    await screen.findByText("Moving");
    await holdMotion();
  });

  movesAfterOneThatIsStuck("and went on after the last step it ends with", async () => {
    // The step registered first runs last.
    await new Promise<void>((resolve) => {
      onTestFinished(() => {
        resolve();
      });
    });
    await holdMotion();
  });

  describe("sees Motion's moves start at once", () => {
    const stoppedFor = 300;

    it("the one that stops the clock for a while", async () => {
      await holdMotion();
      await waitFor(() => {
        const clock = Number(document.timeline.currentTime);
        expect(performance.now() - clock).toBeGreaterThan(stoppedFor);
      });
    });

    it("the one after it", async () => {
      render(
        <LazyMotion features={domAnimation}>
          <m.p initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
            Moving
          </m.p>
        </LazyMotion>,
      );
      const move = await waitFor(() => {
        const [started] = screen.getByText("Moving").getAnimations();
        if (!started) throw new Error("It does not move.");
        return started;
      });
      expect(Number(move.currentTime), "how long ago it started").toBeGreaterThan(-stoppedFor / 2);
    });
  });
});
