import { createMemoryHistory } from "@tanstack/react-router";
import type { Channel } from "@tauri-apps/api/core";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { onTestFinished } from "vitest";
import { page } from "vitest/browser";
import { z } from "zod";

import { noSessions } from "@/ipc/queries";
import { type Session, TURN_PAGE, type TurnEvent } from "@/ipc/bindings";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { catchDisclosureMoves } from "@/test/animations";
import { settingsWith } from "@/test/settings";

import { App } from "./App";

import "@/styles/global.css";

/** A session that already has `count` finished turns, as one that has been used for a long time. */
function longSession(count: number): Session {
  return {
    id: "session-1",
    projectId: "playground",
    agent: "demo",
    title: "A long session",
    createdAt: "2026-09-30T14:05:09Z",
    updatedAt: "2026-09-30T14:05:10Z",
    pinned: false,
    archivedAt: null,
    linkedFrom: null,
    turns: Array.from({ length: count }, (_, index) => ({
      id: `turn-${index + 1}`,
      prompt: `Message number ${index + 1}`,
      origin: { kind: "message" },
      startedAt: "2026-09-30T14:05:10Z",
      status: "done",
      canRewind: false,
      items: [
        {
          type: "text",
          id: `text-${index + 1}`,
          text: `Reply number ${index + 1}. It is a short answer with **bold** text.`,
        },
      ],
    })),
  };
}

function startRust(session: Session) {
  Object.assign(globalThis, { isTauri: true });
  mockWindows("main");
  let channel: Channel<TurnEvent> | undefined;
  mockIPC(
    (command, payload) => {
      if (command === "app_info") return { name: "Arden Code", version: "0.1.0" };
      if (command === "get_settings") return settingsWith();
      if (command === "list_sessions") return noSessions;
      if (command === "get_session") return structuredClone(session);
      if (command === "send_message") {
        const { text, onEvent } = z
          .object({ text: z.string(), onEvent: z.custom<Channel<TurnEvent>>() })
          .parse(payload);
        channel = onEvent;
        session.turns.push({
          id: `turn-${session.turns.length + 1}`,
          prompt: text,
          origin: { kind: "message" },
          startedAt: "2026-09-30T14:05:10Z",
          status: "running",
          canRewind: false,
          items: [],
        });
        return structuredClone(session);
      }
      return null;
    },
    { shouldMockEvents: true },
  );
  return {
    emit(event: TurnEvent) {
      channel?.onmessage(event);
    },
  };
}

const paragraph = (number: number): TurnEvent => ({
  type: "textDelta",
  turnId: "turn-301",
  itemId: "turn-301-text",
  text: `Paragraph ${number} of a long reply that goes on and on.\n\n`,
});

const transcript = () => screen.getByRole("main", { name: "Session" });
const rows = () => transcript().querySelectorAll("article");
const jump = () => screen.queryByRole("button", { name: "Jump to latest" });
const distanceFromEnd = () => {
  const element = transcript();
  return element.scrollHeight - element.scrollTop - element.clientHeight;
};

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

function openLongSession(count: number) {
  const rust = startRust(longSession(count));
  render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
  return rust;
}

/**
 * Waits until the transcript is drawn the same on two frames in a row: everything in it measured,
 * and the view no longer moving.
 */
async function transcriptStill() {
  let last = "";
  await waitFor(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const now = `${transcript().scrollTop} ${transcript().scrollHeight}`;
    const same = now === last;
    last = now;
    expect(same, "the transcript still moves").toBe(true);
  });
}

/** Holds every animation frame back, as on a busy machine, until the function it returns is called. */
function holdFrames(): () => void {
  const late: FrameRequestCallback[] = [];
  const frames = vi
    .spyOn(window, "requestAnimationFrame")
    .mockImplementation((callback) => late.push(callback));
  const draw = () => {
    frames.mockRestore();
    for (const callback of late.splice(0)) requestAnimationFrame(callback);
  };
  onTestFinished(draw);
  return draw;
}

/** Scrolls up from the end, lets the frames held back come, and returns how far they moved the view. */
async function movedAfterScrollingUp(drawFrames: () => void): Promise<number> {
  await waitFor(() => {
    expect(distanceFromEnd()).toBeLessThan(2);
  });
  transcript().scrollTop -= 600;
  const scrolledTo = distanceFromEnd();

  drawFrames();
  await transcriptStill();

  return Math.abs(distanceFromEnd() - scrolledTo);
}

/** Makes the last turn 200 pixels taller, which the app follows in the next frame. */
function growLastTurn(): HTMLElement {
  const turn = [...rows()].at(-1);
  if (!turn) throw new Error("no turn is drawn");
  turn.style.minHeight = `${turn.offsetHeight + 200}px`;
  return turn;
}

/** The first turn that the view shows the start of. */
function turnInView(): HTMLElement {
  const { top } = transcript().getBoundingClientRect();
  const turn = [...rows()].find((row) => row.getBoundingClientRect().top >= top);
  if (!turn) throw new Error("no turn is in view");
  return turn;
}

describe("A long session", () => {
  it("draws only the messages that are on the screen, and opens at the end", async () => {
    openLongSession(2000);

    expect(await screen.findByText("Message number 2000")).toBeVisible();

    expect(rows().length).toBeGreaterThan(0);
    expect(rows().length).toBeLessThan(40);
    expect(rows()[0]).toHaveAttribute("aria-setsize", "2000");
    expect(jump()).toBeNull();
  });

  it("leaves you where you scroll to right after it opens, before its first frames are drawn", async () => {
    const drawFrames = holdFrames();
    openLongSession(300);
    await screen.findByText("Message number 300");

    expect(await movedAfterScrollingUp(drawFrames)).toBeLessThan(2);
  });

  it("leaves you where you scroll to right after Jump to latest, before its frames are drawn", async () => {
    openLongSession(300);
    await screen.findByText("Message number 300");
    await transcriptStill();
    transcript().scrollTop = 0;
    const button = await screen.findByRole("button", { name: "Jump to latest" });
    await transcriptStill();

    const drawFrames = holdFrames();
    act(() => {
      button.click();
    });
    await screen.findByText("Message number 300");

    expect(await movedAfterScrollingUp(drawFrames)).toBeLessThan(2);
  });

  it("leaves you where you scroll to when the turns there are drawn before the scroll is reported", async () => {
    const drawFrames = holdFrames();
    const timers = vi.spyOn(window, "setTimeout");
    onTestFinished(() => {
      timers.mockRestore();
    });
    openLongSession(300);
    await screen.findByText("Message number 300");
    // The virtualizer looks where the view is this long after a scroll, whatever was reported since.
    const look = await waitFor(() => {
      const timer = timers.mock.calls.findLast(([, delay]) => delay === 150)?.[0];
      if (typeof timer !== "function") throw new Error("the virtualizer has not seen a scroll");
      return timer;
    });

    transcript().scrollTop -= 600;
    const seen = turnInView();
    const place = seen.getBoundingClientRect().top;
    act(() => {
      look();
    });
    drawFrames();
    await transcriptStill();

    expect(Math.abs(seen.getBoundingClientRect().top - place)).toBeLessThan(2);
  });

  it("shows Jump to latest once you scroll up, and brings you back to the end with it", async () => {
    const user = userEvent.setup();
    openLongSession(2000);
    await screen.findByText("Message number 2000");

    transcript().scrollTop = 0;

    const button = await screen.findByRole("button", { name: "Jump to latest" });
    expect(await screen.findByText("Message number 1")).toBeVisible();
    await user.click(button);

    expect(await screen.findByText("Message number 2000")).toBeVisible();
    await waitFor(() => {
      expect(jump()).toBeNull();
    });
  });

  it("leaves you where you scroll to when a turn has just grown, before that is drawn", async () => {
    openLongSession(300);
    await screen.findByText("Message number 300");
    await transcriptStill();

    const turn = growLastTurn();
    // Called after the app's own observers, which are older, and before it draws the new size.
    const scrolledTo = await new Promise<number>((resolve) => {
      const sizes = new ResizeObserver(() => {
        sizes.disconnect();
        transcript().scrollTop -= 600;
        resolve(distanceFromEnd());
      });
      sizes.observe(turn);
    });
    await transcriptStill();

    expect(Math.abs(distanceFromEnd() - scrolledTo)).toBeLessThan(2);
  });

  it("keeps the end in view when a turn grows just as the view becomes taller", async () => {
    openLongSession(300);
    await screen.findByText("Message number 300");
    await transcriptStill();

    // As when a long message leaves the message box and its turn arrives: the browser moves the
    // view up to fill it, and the end is further away by the time it reports that scroll.
    transcript().style.top = "-200px";
    expect(distanceFromEnd()).toBeLessThan(2);
    growLastTurn();
    await transcriptStill();

    expect(distanceFromEnd()).toBeLessThan(2);
    expect(jump()).toBeNull();
  });

  it("keeps the end in view while a reply streams, and leaves you where you are once you scroll up", async () => {
    const user = userEvent.setup();
    const rust = openLongSession(300);
    await screen.findByText("Message number 300");
    await user.click(screen.getByRole("textbox", { name: "Message" }));
    await user.keyboard("Tell me a lot{Enter}");
    await screen.findByText("The Demo agent is replying…");

    for (let number = 1; number <= 40; number += 1) rust.emit(paragraph(number));

    expect(await screen.findByText(/Paragraph 40 of a long reply/)).toBeVisible();
    await waitFor(() => {
      expect(distanceFromEnd()).toBeLessThan(90);
    });

    // Up from the end, with the reply still drawn below the view, so what it is sent next is drawn
    // too.
    transcript().scrollTop -= 400;
    await waitFor(() => {
      expect(jump()).not.toBeNull();
    });
    // Messages that were just drawn are measured, which can move the view a little.
    await transcriptStill();
    const before = transcript().scrollTop;
    for (let number = 41; number <= 60; number += 1) rust.emit(paragraph(number));
    expect(await screen.findByText(/Paragraph 60 of a long reply/)).toBeInTheDocument();
    await transcriptStill();

    expect(Math.abs(transcript().scrollTop - before)).toBeLessThan(4);
    expect(jump()).not.toBeNull();
  });
});

/** The p-th value (0 to 1) of a list of numbers. */
function percentile(values: number[], p: number): number {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
}

/**
 * Scrolls down for this many frames, a quarter of the view in each, which is as fast as a person
 * scrolls, and returns how long each frame took.
 */
async function scrollThrough(element: HTMLElement, steps: number): Promise<number[]> {
  const durations: number[] = [];
  const distance = element.clientHeight / 4;
  let last = performance.now();
  for (let step = 0; step < steps; step += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each frame follows the one before
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        element.scrollTop += distance;
        resolve();
      });
    });
    const now = performance.now();
    durations.push(now - last);
    last = now;
  }
  return durations;
}

/** How long each frame takes from a change until `ms` later. */
async function framesAfter(change: () => void, ms: number): Promise<number[]> {
  const durations: number[] = [];
  const started = performance.now();
  let last = started;
  change();
  while (last - started < ms) {
    // oxlint-disable-next-line no-await-in-loop -- each frame follows the one before
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const now = performance.now();
    durations.push(now - last);
    last = now;
  }
  return durations;
}

describe("Following a reply as it streams (#132)", () => {
  it("keeps the end of a growing reply in view on the frame it grows, never a frame behind", async () => {
    const user = userEvent.setup();
    const rust = openLongSession(300);
    await screen.findByText("Message number 300");
    await user.click(screen.getByRole("textbox", { name: "Message" }));
    await user.keyboard("Tell me a lot{Enter}");
    await screen.findByText("The Demo agent is replying…");
    rust.emit(paragraph(0));
    await screen.findByText(/Paragraph 0 of a long reply/);
    const reply = [...rows()].at(-1);
    if (!reply) throw new Error("no reply");

    // What each frame is about to show: the app's own observers have run, the paint has not. This
    // observer is made after the app's, so the browser calls it after them in the same frame.
    const behind: number[] = [];
    const observer = new ResizeObserver(() => {
      behind.push(distanceFromEnd());
    });
    observer.observe(reply);
    onTestFinished(() => {
      observer.disconnect();
    });
    for (let number = 1; number <= 30; number += 1) {
      rust.emit(paragraph(number));
      // oxlint-disable-next-line no-await-in-loop -- a piece of the reply about every 25 ms, as Claude Code sends
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(await screen.findByText(/Paragraph 30 of a long reply/)).toBeVisible();

    expect(behind.length).toBeGreaterThan(10);
    expect(Math.max(...behind)).toBeLessThan(2);
  });
});

describe("Following a disclosure as it opens (ADR 0110)", () => {
  it("keeps the end in view on every frame while the last turn's thinking opens", async () => {
    const session = longSession(50);
    session.turns.at(-1)?.items.push({
      type: "thinking",
      id: "thinking-50",
      text: "First I will read the file.\nThen I will change it.\nThen I will run the tests.",
    });
    startRust(session);
    render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
    await screen.findByText("Message number 50");
    const turn = [...rows()].at(-1);
    if (!turn) throw new Error("no turn");
    const moves = await catchDisclosureMoves();

    const behind: number[] = [];
    const observer = new ResizeObserver(() => {
      behind.push(distanceFromEnd());
    });
    observer.observe(turn);
    onTestFinished(() => {
      observer.disconnect();
    });
    screen.getByText("Thinking").click();
    // The move is drawn 20ms at a time, each on a frame of its own: a busy machine draws a real
    // 160ms move in too few frames to tell.
    const opening = await moves.next();
    for (let ms = 0; ms <= opening.duration; ms += 20) {
      // oxlint-disable-next-line no-await-in-loop -- one frame after the other
      await opening.drawAt(ms);
    }
    await opening.end();

    expect(screen.getByText(/Then I will run the tests/)).toBeVisible();
    expect(behind.length, "the turn grew over several frames").toBeGreaterThan(3);
    expect(Math.max(...behind)).toBeLessThan(2);
  });
});

describe("Benchmark: a session of 10,000 messages", () => {
  it("opens quickly, draws only a screenful, and scrolls without dropping many frames", async ({
    annotate,
  }) => {
    const started = performance.now();
    openLongSession(10_000);
    expect(await screen.findByText("Message number 10000", {}, { timeout: 15_000 })).toBeVisible();
    const opened = performance.now() - started;
    const drawn = rows().length;
    expect(drawn).toBeLessThan(60);

    transcript().scrollTop = 0;
    await screen.findByText("Message number 1");
    const frames = await act(() => scrollThrough(transcript(), 200));
    // At the end already, there would be nothing left to scroll and every frame would be fast.
    expect(distanceFromEnd()).toBeGreaterThan(transcript().scrollTop);

    const p50 = percentile(frames, 0.5);
    const p95 = percentile(frames, 0.95);
    const slow = frames.filter((duration) => duration > 100).length;
    // The numbers are printed so a slow run can be compared with a fast one.
    await annotate(
      `10,000 messages: opened in ${Math.round(opened)} ms, ${drawn} drawn, frames p50 ${p50.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, ${slow} slower than 100 ms`,
    );
    // Generous limits, so that a slow machine does not fail: a version that draws every message
    // takes many seconds to open and makes every frame slower than these.
    expect(opened).toBeLessThan(10_000);
    // The typical frame is judged, not the worst: other tests run beside this one and now and then
    // steal a few frames.
    expect(p50).toBeLessThan(40);
    expect(slow).toBeLessThan(frames.length * 0.1);
    expect(rows().length).toBeLessThan(60);
  }, 60_000);

  it("opens and closes the side panels without dropping many frames (#412)", async ({
    annotate,
  }) => {
    openLongSession(10_000);
    await screen.findByText("Message number 10000", {}, { timeout: 15_000 });
    await transcriptStill();

    const first: number[] = [];
    const rest: number[] = [];
    for (const name of ["Inspector", "Sidebar", "Sidebar", "Inspector", "Inspector", "Inspector"]) {
      const toggle = screen.getByRole("button", { name });
      // A panel travels for 240 ms.
      // oxlint-disable-next-line no-await-in-loop -- one panel after the other
      const [one = 0, ...others] = await act(() =>
        framesAfter(() => {
          toggle.click();
        }, 260),
      );
      first.push(one);
      rest.push(...others);
    }

    const [p50, p95] = [percentile(rest, 0.5), percentile(rest, 0.95)];
    await annotate(
      `10,000 messages, a panel opened or closed ${first.length} times: the frame that lays it out p50 ${percentile(first, 0.5).toFixed(1)} ms, the ${rest.length} on its way p50 ${p50.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms`,
    );
    expect(p50).toBeLessThan(40);
    // The session is at its end, where it was, through all of it.
    expect(distanceFromEnd()).toBeLessThan(2);
  }, 60_000);

  it("keeps up with a reply that streams while its items come in (#413)", async ({ annotate }) => {
    const user = userEvent.setup();
    const rust = openLongSession(10_000);
    await screen.findByText("Message number 10000", {}, { timeout: 15_000 });
    await transcriptStill();
    await user.type(screen.getByRole("textbox", { name: "Message" }), "Tell me a lot{Enter}");
    await screen.findByText("Tell me a lot", { selector: "p" });
    const turnId = "turn-10001";

    // Ten rounds of a tool call that comes in and ends, then text in ten pieces, 25 ms apart.
    const frames: number[] = [];
    for (let round = 0; round < 10; round += 1) {
      const call = {
        type: "toolCall",
        id: `call-${round}`,
        name: "Read",
        input: `src/file-${round}.ts`,
        status: "running",
        output: null,
      } as const;
      const pieces: TurnEvent[] = [
        { type: "itemAdded", turnId, item: call },
        { type: "toolCallEnded", turnId, itemId: call.id, status: "done", output: "Read." },
        ...Array.from({ length: 10 }, (_, piece): TurnEvent => ({
          type: "textDelta",
          turnId,
          itemId: `text-${round}`,
          text: `Piece ${piece} of round ${round}, which goes on and on. `,
        })),
      ];
      for (const piece of pieces) {
        // oxlint-disable-next-line no-await-in-loop -- one piece after the other, as they stream
        const drawn = await act(() =>
          framesAfter(() => {
            rust.emit(piece);
          }, 25),
        );
        frames.push(...drawn);
      }
    }

    const [p50, p95] = [percentile(frames, 0.5), percentile(frames, 0.95)];
    const slow = frames.filter((duration) => duration > 100).length;
    await annotate(
      `10,000 messages, a reply of 120 pieces: ${frames.length} frames p50 ${p50.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, ${slow} slower than 100 ms`,
    );
    expect(await screen.findByText(/Piece 9 of round 9/)).toBeVisible();
    expect(p50).toBeLessThan(40);
    expect(slow).toBeLessThan(frames.length * 0.1);
    expect(distanceFromEnd()).toBeLessThan(2);
  }, 60_000);
});

/**
 * Rust with a session of `count` turns that it sends by page, as `get_session` and
 * `earlier_turns` do (ADR 0101). Records what the page asked for.
 */
function startPagedRust(count: number) {
  const session = longSession(count);
  const asked: string[] = [];
  Object.assign(globalThis, { isTauri: true });
  mockWindows("main");
  mockIPC(
    (command, payload) => {
      if (command === "app_info") return { name: "Arden Code", version: "0.1.0" };
      if (command === "get_settings") return settingsWith();
      if (command === "list_sessions") return noSessions;
      if (command === "get_session") {
        const { turns } = z.object({ turns: z.number() }).parse(payload);
        asked.push(`get_session ${turns}`);
        const latest = Math.max(turns, TURN_PAGE);
        const from = Math.max(0, session.turns.length - latest);
        return {
          ...structuredClone(session),
          turns: session.turns.slice(from),
          earlierTurns: from,
        };
      }
      if (command === "earlier_turns") {
        const { before } = z.object({ before: z.string() }).parse(payload);
        asked.push(`earlier_turns ${before}`);
        const end = session.turns.findIndex((turn) => turn.id === before);
        const from = Math.max(0, end - TURN_PAGE);
        return { turns: structuredClone(session.turns.slice(from, end)), earlier: from };
      }
      return null;
    },
    { shouldMockEvents: true },
  );
  render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
  return asked;
}

/** Where the turn with a message is in the transcript, from the transcript's top. */
const placeOf = (text: string) =>
  (screen.getByText(text).closest("article")?.getBoundingClientRect().top ?? Number.NaN) -
  transcript().getBoundingClientRect().top;

describe("A long session comes by page (ADR 0101)", () => {
  it("opens with its latest turns, and reads earlier ones at the top while keeping your place", async () => {
    const asked = startPagedRust(130);
    expect(await screen.findByText("Message number 130")).toBeVisible();
    await transcriptStill();
    expect(asked).toEqual([`get_session ${TURN_PAGE}`]);

    transcript().scrollTop = 0;
    await screen.findByText("Message number 80");
    await transcriptStill();
    expect(asked).toContain("earlier_turns turn-81");
    // The turn that was at the top stays where it was, with the earlier ones above it.
    expect(Math.abs(placeOf("Message number 81"))).toBeLessThan(40);
    expect(transcript().scrollTop).toBeGreaterThan(1000);

    transcript().scrollTop = 0;
    await screen.findByText("Message number 30");
    transcript().scrollTop = 0;
    expect(await screen.findByText("Message number 1")).toBeVisible();
    await transcriptStill();
    expect(asked.filter((call) => call.startsWith("earlier_turns"))).toEqual([
      "earlier_turns turn-81",
      "earlier_turns turn-31",
    ]);
  });
});

/** The turn whose article has the focus, by its message. */
const focusedMessage = () =>
  document.activeElement?.closest("article")?.querySelector("p")?.textContent ?? null;

describe("Moving through the turns with the keys (F-038)", () => {
  it("moves the focus from turn to turn with Page Up and Page Down, and keeps the focused turn drawn", async () => {
    const user = userEvent.setup();
    openLongSession(300);
    await screen.findByText("Message number 300");
    await transcriptStill();

    const last = screen.getByRole("article", { name: /Message number 300/ });
    expect(last).toHaveAttribute("tabindex", "0");
    last.focus();
    await user.keyboard("{PageUp}");
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole("article", { name: /Message number 299/ }),
      );
    });
    await user.keyboard("{PageDown}");
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole("article", { name: /Message number 300/ }),
      );
    });

    // Far from the focused turn, it stays drawn so the focus is not lost.
    transcript().scrollTop = 0;
    expect(await screen.findByText("Message number 1")).toBeVisible();
    await transcriptStill();
    expect(document.activeElement?.closest("article")).toHaveAccessibleName(/Message number 300/);
    expect(focusedMessage()).not.toBeNull();
  });

  it("reads the turns before the first one with Page Up, and moves the focus to the one before", async () => {
    const user = userEvent.setup();
    const asked = startPagedRust(60);
    await screen.findByText("Message number 60");
    await transcriptStill();

    // From the last turn up past the first one read, a key at a time.
    screen.getByRole("article", { name: /Message number 60/ }).focus();
    for (let number = 59; number >= 10; number -= 1) {
      // oxlint-disable-next-line no-await-in-loop -- one key after the other
      await user.keyboard("{PageUp}");
      // oxlint-disable-next-line no-await-in-loop -- each move lands before the next key
      await waitFor(() => {
        expect(document.activeElement).toHaveAccessibleName(
          new RegExp(`Message number ${number}\\b`),
        );
      });
    }
    expect(asked).toContain("earlier_turns turn-11");
  });

  it("gives the focus to the last turn with Jump to latest (F-169)", async () => {
    const user = userEvent.setup();
    openLongSession(300);
    await screen.findByText("Message number 300");
    transcript().scrollTop = 0;

    await user.click(await screen.findByRole("button", { name: "Jump to latest" }));

    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole("article", { name: /Message number 300/ }),
      );
    });
  });
});
