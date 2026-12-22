import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import type { Item, Session, Turn } from "@/ipc/bindings";
import { contrastRatio } from "@/lib/contrast";
import { drawn, everyTheme, over } from "@/test/colors";
import { openPage } from "@/test/everyPage";
import { folderProject, sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

const project = folderProject("arden", "arden-desktop-cockpit", true);
const transcript = () => screen.getByRole("main", { name: "Session" });
const box = (element: Element) => element.getBoundingClientRect();

const text = (id: string, said: string): Item => ({ type: "text", id, text: said });
const tool = (id: string, output: string | null = null): Item => ({
  type: "toolCall",
  id,
  name: "Bash",
  input: "ls",
  status: "done",
  output,
});

const turn = (id: string, items: Item[], more: Partial<Turn> = {}): Turn => ({
  id,
  prompt: `Message ${id}`,
  origin: { kind: "message" },
  startedAt: "2026-10-02T09:00:00Z",
  status: "done",
  items,
  canRewind: false,
  ...more,
});

async function open(turns: Turn[], more: Partial<Session> = {}) {
  startSessionsRust({
    folders: [project],
    sessions: [{ ...sessionNamed("session-1", "Fix the slider", project.id), turns, ...more }],
  });
  render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
  await screen.findByRole("main", { name: "Session" });
  await document.fonts.ready;
}

/** The `time` of the message sent at `date`. */
function timeOf(date: Date): HTMLElement {
  const time = transcript().querySelector(`time[datetime="${date.toISOString()}"]`);
  if (!(time instanceof HTMLElement)) throw new Error("no time");
  return time;
}

/** What fades out over the end of the transcript: the last lines, or a band under Jump to latest. */
function fade(kind: "fade" | "band" = "fade"): Element {
  const found = transcript().querySelector(`[data-${kind}]`);
  if (!found) throw new Error(`no ${kind}`);
  return found;
}

/** How far it is from the end of what shows of the transcript. */
const toTheEnd = (element: Element) => box(transcript()).bottom - box(element).bottom;

/** The project's icon and name, in the session's header. */
function headerProject(): HTMLElement {
  const about = screen.getByRole("region", { name: "About this session" });
  const shown = within(about).getByText("arden-desktop-cockpit").parentElement;
  if (!shown) throw new Error("no project");
  return shown;
}

beforeEach(async () => {
  await page.viewport(1280, 800);
});

describe("when a message was sent (#409)", () => {
  // The person's own clock: five past two in the afternoon.
  const now = new Date(2026, 8, 30, 14, 5);
  const earlier = new Date(2026, 8, 27, 9, 30);
  const full = "9/30/2026, 2:05 PM";

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("is short on the page: the time today, the day before that", async () => {
    await open([
      turn("before", [], { startedAt: earlier.toISOString() }),
      turn("now", [], { startedAt: now.toISOString() }),
    ]);

    expect(within(timeOf(now)).getByText("2:05 PM")).toBeVisible();
    expect(within(timeOf(earlier)).getByText("Sep 27")).toBeVisible();
  });

  it("is the full date in a tooltip, and for a screen reader", async () => {
    const user = userEvent.setup();
    await open([turn("now", [], { startedAt: now.toISOString() })]);

    const read = within(timeOf(now)).getByText(full);
    expect(read.closest("[aria-hidden]")).toBeNull();
    expect(box(read).width).toBeLessThanOrEqual(1);
    await user.hover(timeOf(now));
    expect(await screen.findByRole("tooltip")).toHaveTextContent(full);
  });

  it("is the full date on the page while the message has the keyboard's focus", async () => {
    const user = userEvent.setup();
    await open([turn("now", [], { startedAt: now.toISOString() })]);

    const read = within(timeOf(now)).getByText(full);
    transcript().focus();
    await user.tab();
    expect(screen.getByRole("article")).toHaveFocus();
    expect(box(read).width).toBeGreaterThan(40);
  });
});

describe("the space in a reply (#409)", () => {
  it("is the same above text after a tool call, under it, and between its paragraphs", async () => {
    await open([
      turn("one", [
        tool("a"),
        tool("b"),
        text("c", "First paragraph.\n\nSecond paragraph."),
        tool("d"),
        text("e", "# A heading\n\nLast paragraph."),
      ]),
    ]);
    const first = await screen.findByText("First paragraph.");
    const second = screen.getByText("Second paragraph.");
    const heading = screen.getByText("A heading");
    const [a, b, d] = transcript().querySelectorAll("[data-item=toolCall]");
    if (!a || !b || !d) throw new Error("no tool calls");

    const between = box(second).top - box(first).bottom;
    expect(between).toBe(16);
    expect(box(b).top - box(a).bottom).toBe(0);
    expect(box(first).top - box(b).bottom).toBe(between);
    expect(box(d).top - box(second).bottom).toBe(between);
    expect(box(heading).top - box(d).bottom).toBe(between);
  });
});

describe("what scrolls under the message box (#409)", () => {
  const long = Array.from({ length: 12 }, (_, index) =>
    turn(`turn-${index}`, [text(`text-${index}`, "Words that fill the line. ".repeat(60))]),
  );
  it("fades out over the transcript's end", async () => {
    await open(long);

    await waitFor(() => {
      expect(toTheEnd(fade())).toBe(0);
    });
    expect(getComputedStyle(fade()).backgroundImage).toMatch(/^linear-gradient\(to top/);
    expect(getComputedStyle(fade()).pointerEvents).toBe("none");
    // At the end nothing is covered: the last turn's own space is as high as the fade.
    const reply = screen.getAllByText(/^Words that fill the line/).at(-1);
    if (!reply) throw new Error("no reply");
    expect(box(reply).bottom).toBeLessThanOrEqual(box(fade()).top);
  });

  it("leaves Jump to latest a band with no words behind it", async () => {
    await open(long);
    transcript().scrollTop = 0;

    const jump = await screen.findByRole("button", { name: "Jump to latest" });
    await waitFor(() => {
      expect(toTheEnd(fade("band"))).toBe(0);
    });
    // The page's own color up to there, then the fade.
    const [, band] = /(\d+)px/.exec(getComputedStyle(fade("band")).backgroundImage) ?? [];
    expect(box(jump).top).toBeGreaterThanOrEqual(box(fade("band")).bottom - Number(band));
    // What the keyboard scrolls to stops above the band.
    expect(
      Number.parseFloat(getComputedStyle(transcript()).scrollPaddingBottom),
    ).toBeGreaterThanOrEqual(box(fade("band")).height);
  });

  it("does not cover the end of the message Page Down moves to", async () => {
    const user = userEvent.setup();
    const short = Array.from({ length: 30 }, (_, index) =>
      turn(`turn-${index}`, [text(`text-${index}`, "A short reply.")]),
    );
    await open(short);
    await waitFor(() => {
      expect(screen.getAllByRole("article").at(-1)).toHaveAttribute("aria-posinset", "30");
    });
    transcript().scrollTop = 0;
    const first = await screen.findByRole("article", { name: /turn-0\b/ });
    first.focus();

    for (let at = 2; at <= 9; at += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one key after the other
      await user.keyboard("{PageDown}");
      // oxlint-disable-next-line no-await-in-loop
      await waitFor(() => {
        expect(document.activeElement).toHaveAttribute("aria-posinset", String(at));
      });
      if (!document.activeElement) throw new Error("no focus");
      expect(box(document.activeElement).bottom).toBeLessThanOrEqual(box(fade("band")).top + 1);
    }
  });
});

describe("the Copy button of code and tables (#409)", () => {
  const code = `\`\`\`ts\n${"const answer = 42;\n".repeat(80)}\`\`\``;
  const table = "| Check | Result |\n| --- | --- |\n| Unit tests | Passed |";

  it("is on code's first line at first, and stays in view while the code scrolls by", async () => {
    // The code is in the second turn, so its place counts the first one's height.
    const words = "Words. ".repeat(600);
    await open([turn("one", [text("a", words)]), turn("two", [text("b", `${code}\n\n${words}`)])]);
    transcript().scrollTop = 200;
    const copy = await screen.findByRole("button", { name: "Copy code" });
    const block = transcript().querySelector("[data-streamdown=code-block]");
    if (!block) throw new Error("no code");
    const from = () => box(copy).top - box(block).top;

    transcript().scrollTop += box(block).top - box(transcript()).top - 100;
    await waitFor(() => {
      expect(from()).toBeGreaterThanOrEqual(0);
      expect(from()).toBeLessThan(16);
    });
    transcript().scrollTop += 300;
    await waitFor(() => {
      expect(box(copy).top - box(transcript()).top).toBeGreaterThanOrEqual(8);
      expect(box(copy).top - box(transcript()).top).toBeLessThan(24);
    });
  });

  it("is in a table's first row, clear of its words", async () => {
    await open([turn("one", [text("a", table)])]);
    const copy = await screen.findByRole("button", { name: "Copy table" });
    const row = screen.getAllByRole("row")[0];
    const last = screen.getByRole("columnheader", { name: "Result" });
    if (!row) throw new Error("no row");

    expect(box(copy).top).toBeGreaterThanOrEqual(box(row).top);
    expect(box(copy).bottom).toBeLessThanOrEqual(box(row).bottom);
    const room = Number.parseFloat(getComputedStyle(last).paddingInlineEnd);
    expect(box(last).right - room).toBeLessThanOrEqual(box(copy).left);
  });
});

describe("a session's header (#409)", () => {
  it.each([1280, 900, 700, 600, 500])(
    "has the project's name readable or not at all at %i px",
    async (width) => {
      await page.viewport(width, 800);
      await open([], { title: "A session with quite a long title that fills the whole header" });

      const shown = box(headerProject()).width;
      expect(shown <= 1 || shown > 80, `the project's name is ${shown} px wide`).toBe(true);
      expect(box(screen.getByRole("heading", { level: 1 })).width).toBeGreaterThan(80);
    },
  );

  it("keeps the project's name for a screen reader where it is not shown", async () => {
    await page.viewport(500, 800);
    await open([]);

    expect(box(headerProject()).width).toBeLessThanOrEqual(1);
    expect(headerProject().closest("[aria-hidden]")).toBeNull();
  });
});

describe("the open session's row in the sidebar (#409)", () => {
  it.each(everyTheme)("can be told from the sidebar, and read, in %s", async (theme) => {
    await openPage("/session/session-1", { theme });
    const sidebar = screen.getByRole("complementary", { name: "Sidebar" });
    const row = within(sidebar).getByRole("link", { name: "Fix the slider" });

    const around = over(drawn(getComputedStyle(sidebar).backgroundColor), [0, 0, 0]);
    const fill = over(drawn(getComputedStyle(row).backgroundColor), around);
    expect(contrastRatio(fill, around)).toBeGreaterThanOrEqual(1.2);
  });
});
