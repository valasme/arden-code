import { createMemoryHistory } from "@tanstack/react-router";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import type { Item, Turn } from "@/ipc/bindings";
import { useDraftsStore } from "@/state/drafts";
import { useLayoutStore } from "@/state/layout";
import { animationsDone, frameDrawn, holdMotion, moveOf, movesOf } from "@/test/animations";
import { folderProject, sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

type Options = NonNullable<Parameters<typeof startSessionsRust>[0]>;

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
});

const text = (id: string, said: string): Item => ({ type: "text", id, text: said });
const tool = (id: string, status: "running" | "done" = "done"): Item => ({
  type: "toolCall",
  id,
  name: "Bash",
  input: `run ${id}`,
  status,
  output: null,
});
const approval = {
  type: "approval",
  id: "approval-1",
  toolCallId: null,
  action: "runCommand",
  subject: "npm test",
  detail: "Run the tests",
  rule: null,
  folder: null,
  state: "waiting",
} as const satisfies Item;
const questions = {
  type: "questions",
  id: "questions-1",
  toolCallId: null,
  questions: [
    {
      header: "Library",
      question: "Which library should the app use?",
      options: [
        { label: "React", description: null },
        { label: "Vue", description: null },
      ],
      multiSelect: false,
    },
  ],
  answers: [],
  state: "waiting",
} as const satisfies Item;
const plan = {
  type: "plan",
  id: "plan-1",
  toolCallId: null,
  plan: "1. Read the build script\n2. Fix the path",
  feedback: null,
  state: "waiting",
} as const satisfies Item;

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

/** A Claude session with these turns, open and at rest. */
async function openSession(turns: Turn[], options: Options = {}) {
  const rust = startSessionsRust({
    sessions: [{ ...sessionNamed("session-1", "Fix it", "playground", "claude"), turns }],
    reduceMotion: "off",
    ...options,
  });
  render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
  await screen.findByRole("textbox", { name: "Message" });
  await animationsDone(document.body);
  return { rust, user: userEvent.setup() };
}

/** The same with a message sent, whose reply is running and at rest. */
async function replying(turns: Turn[] = [], options: Options = {}) {
  const opened = await openSession(turns, options);
  await opened.user.type(screen.getByRole("textbox", { name: "Message" }), "Go on{Enter}");
  await screen.findByText("Claude is replying…");
  await animationsDone(document.body);
  return { ...opened, turnId: `turn-${turns.length + 1}` };
}

const transcript = () => screen.getByRole("main", { name: "Session" });

const distanceFromEnd = () => {
  const { scrollHeight, scrollTop, clientHeight } = transcript();
  return scrollHeight - scrollTop - clientHeight;
};

/** What is on the move among the messages, but for what answers the pointer. */
const moving = () =>
  screen
    .getByRole("feed")
    .getAnimations({ subtree: true })
    .map(({ effect }) => (effect instanceof KeyframeEffect ? effect.target : null))
    .filter((each) => each !== null && !each.matches("button, a, summary"));

/** The part around an element that is on its way, which brings all in it along. */
function comingIn(element: Element): Element {
  const found = moving().find((each) => each?.contains(element));
  if (!found) throw new Error("it does not move");
  return found;
}

const comesIn = ["opacity", "translate"].map((property) => ({
  property,
  duration: 160,
  curve: "cubic-bezier(0, 0, 0, 1)",
}));

describe("What arrives in an open session (#413)", () => {
  it("comes in, a message with the reply it starts", async () => {
    const { user } = await openSession([turn("turn-1", [text("a", "An answer.")])]);
    await holdMotion();

    await user.type(screen.getByRole("textbox", { name: "Message" }), "Go on{Enter}");

    const message = comingIn(await screen.findByText("Go on", { selector: "p" }));
    expect(movesOf(message)).toEqual(comesIn);
    expect(movesOf(comingIn(screen.getByText("Claude is replying…")))).toEqual(comesIn);
    const move = await moveOf(message);
    expect(move.at(0)).toMatchObject({ opacity: 0.2, x: 0, y: 4 });
    expect(move.at(160)).toMatchObject({ opacity: 1, x: 0, y: 0 });
    expect(message).not.toContainElement(screen.getByText("An answer."));
  });

  it.each([
    ["a tool call", tool("tool-1"), () => screen.getByText("run tool-1")],
    ["thinking", { type: "thinking", id: "t", text: "Hm" }, () => screen.getByText("Thinking…")],
    ["an approval request", approval, () => screen.getByRole("group", { name: /run a command/ })],
    ["a question", questions, () => screen.getByRole("form", { name: /asks/ })],
    ["a plan", plan, () => screen.getByRole("group", { name: "Claude has a plan" })],
    ["an error", { type: "error", id: "e", message: "No." }, () => screen.getByText("No.")],
    [
      "a status",
      { type: "status", id: "s", kind: "stopped" },
      () => screen.getByText("You stopped the reply"),
    ],
  ] as [string, Item, () => HTMLElement][])("comes in: %s", async (_, item, found) => {
    const { rust, turnId } = await replying();
    rust.emit({ type: "itemAdded", turnId, item: tool("tool-0") });
    await screen.findByText("run tool-0");
    await animationsDone(document.body);
    await holdMotion();

    rust.emit({ type: "itemAdded", turnId, item });

    await waitFor(found);
    expect(movesOf(comingIn(found()))).toEqual(comesIn);
    // Only it: what was there stays still.
    expect(moving().some((each) => each?.contains(screen.getByText("run tool-0")))).toBe(false);
  });
});

const long = Array.from({ length: 40 }, (_, index) =>
  turn(`turn-${index + 1}`, [tool(`tool-${index + 1}`), text(`text-${index + 1}`, "Done.")]),
);

const elsewhere = (turns: Turn[]) => ({
  sessions: [
    { ...sessionNamed("session-1", "Fix it", "playground", "claude"), turns: [] },
    { ...sessionNamed("session-2", "Another", "playground", "claude"), turns },
  ],
});

describe("What was there in a session (#413)", () => {
  it("does not move when the session is opened, at its end from the first frame", async () => {
    const { user } = await openSession([], elsewhere(long));
    await holdMotion();

    await user.click(screen.getByRole("link", { name: /^Another/ }));

    await screen.findByText("run tool-40");
    expect(moving()).toEqual([]);
    expect(distanceFromEnd()).toBeLessThan(1);
  });

  it("does not move when it is scrolled to, also a message that came in before", async () => {
    const { turnId } = await replying(long);
    await holdMotion();

    transcript().scrollTop = 0;
    await screen.findByText("run tool-1");
    expect(screen.queryByText("Go on", { selector: "p" })).toBeNull();
    transcript().scrollTop = transcript().scrollHeight;

    await screen.findByText("Go on", { selector: "p" });
    expect(turnId).toBe("turn-41");
    expect(moving()).toEqual([]);
  });

  it("does not move when a tool call ends, or when text streams in", async () => {
    const { rust, turnId } = await replying();
    rust.emit({ type: "itemAdded", turnId, item: tool("tool-1", "running") });
    await screen.findByText("run tool-1");
    await animationsDone(document.body);
    await holdMotion();

    rust.emit({ type: "toolCallEnded", turnId, itemId: "tool-1", status: "done", output: "Yes" });
    rust.emit({ type: "textDelta", turnId, itemId: "text-1", text: "Here is the answer." });

    await screen.findByText("Here is the answer.");
    expect(screen.getByText("Yes")).toBeInTheDocument();
    expect(moving()).toEqual([]);
  });

  it("does not move thinking that shows its text as it streams", async () => {
    const { rust, turnId } = await replying([], { transcriptView: "thinking" });
    await holdMotion();

    rust.emit({ type: "itemAdded", turnId, item: { type: "thinking", id: "t", text: "Hm" } });

    expect(await screen.findByText("Hm")).toBeVisible();
    expect(moving()).toEqual([]);
  });

  it("keeps the end in view while something comes in, without a shake", async () => {
    const { rust, turnId } = await replying(long);
    await holdMotion();

    rust.emit({ type: "itemAdded", turnId, item: approval });

    const move = await moveOf(comingIn(await screen.findByText("npm test")));
    await act(frameDrawn);
    const rest = transcript().scrollHeight;
    for (const ms of [0, 40, 80, 120, 160]) {
      move.at(ms);
      // oxlint-disable-next-line no-await-in-loop -- one frame after the other
      await act(frameDrawn);
      expect(distanceFromEnd()).toBeLessThan(1);
      expect(transcript().scrollHeight).toBe(rest);
    }
  });
});

/** The line an answered card folds to, by the words in it. */
async function foldedLine(words: string | RegExp): Promise<HTMLElement> {
  return waitFor(() => {
    const line = screen.getByText(words).closest<HTMLElement>("[data-item]");
    if (!line?.matches(".item-line")) throw new Error("no line");
    return line;
  });
}
const settles = [
  { property: "opacity minHeight", duration: 160, curve: "cubic-bezier(0, 0, 0, 1)" },
];

describe("A card that was answered (#413)", () => {
  it.each<[string, Item, Item, string | RegExp]>([
    [
      "a question",
      questions,
      { ...questions, state: "answered" },
      "Which library should the app use?",
    ],
    ["an approval request", approval, { ...approval, state: "allowed" }, "You allowed"],
    ["a plan", plan, { ...plan, state: "startedAskingFirst" }, /^You started/],
  ])("settles into its answer from where it was: %s", async (_, item, answered, words) => {
    const { rust, turnId } = await replying();
    rust.emit({ type: "itemAdded", turnId, item });
    const button = await screen.findByRole("button", { name: /^(Send|Allow$|Start, asking)/ });
    await animationsDone(document.body);
    const card = button.closest<HTMLElement>("[data-item]")!;
    const before = card.getBoundingClientRect();
    button.focus();
    await holdMotion();

    rust.emit({ type: "itemAdded", turnId, item: answered });

    const line = await foldedLine(words);
    expect(movesOf(line)).toEqual(settles);
    const place = () => line.getBoundingClientRect();
    expect(place().top).toBeCloseTo(before.top, 1);
    expect(place().height).toBeCloseTo(before.height, 1);
    expect(Number(getComputedStyle(line).opacity), "never an empty place").toBeCloseTo(0.2);
    const [move] = line.getAnimations();
    move!.currentTime = 40;
    const halfway = place().height;
    expect(halfway).toBeLessThan(before.height);
    move!.finish();
    expect(place().height).toBeLessThan(halfway);
    expect(getComputedStyle(line).opacity).toBe("1");
  });

  it("gives the focus to its answer at once, and keeps the end in view", async () => {
    const { rust, turnId } = await replying(
      Array.from({ length: 20 }, (_, index) => turn(`turn-${index + 1}`, [tool(`t-${index}`)])),
    );
    rust.emit({ type: "itemAdded", turnId, item: plan });
    const button = await screen.findByRole("button", { name: "Start, asking first" });
    await animationsDone(document.body);
    button.focus();
    await holdMotion();

    rust.emit({
      type: "itemAdded",
      turnId,
      item: { ...plan, state: "startedAskingFirst" } as Item,
    });

    const line = await foldedLine(/^You started/);
    expect(line).toHaveFocus();
    for (const ms of [0, 40, 80, 160]) {
      line.getAnimations()[0]!.currentTime = ms;
      // oxlint-disable-next-line no-await-in-loop -- one frame after the other
      await act(frameDrawn);
      expect(distanceFromEnd()).toBeLessThan(1);
    }
  });

  it("does not move with reduced motion", async () => {
    const { rust, turnId } = await replying([], { reduceMotion: "on" });
    rust.emit({ type: "itemAdded", turnId, item: approval });
    await screen.findByRole("button", { name: "Allow" });
    await holdMotion();

    rust.emit({ type: "itemAdded", turnId, item: { ...approval, state: "allowed" } as Item });

    const line = await foldedLine("You allowed");
    expect(movesOf(line)).toEqual([]);
    expect(line.getBoundingClientRect().height).toBeLessThan(40);
  });
});

const jump = () => screen.queryByRole("button", { name: "Jump to latest" });

const band = () => transcript().querySelector("[data-band]")!;

const fades = (duration: number, curve: string) =>
  expect.arrayContaining([{ property: "opacity", duration, curve }]);

describe("Jump to latest (#413)", () => {
  it("fades in with the band behind it, and can be used at once", async () => {
    const { user } = await openSession(long);
    expect(jump()).toBeNull();
    await holdMotion();

    transcript().scrollTop = 0;

    const button = await screen.findByRole("button", { name: "Jump to latest" });
    const comes = fades(160, "cubic-bezier(0, 0, 0, 1)");
    expect(movesOf(button.parentElement!)).toEqual(comes);
    expect(movesOf(band())).toEqual(comes);
    expect(getComputedStyle(button.parentElement!).opacity).toBe("0");
    await user.click(button);
    await waitFor(() => {
      expect(distanceFromEnd()).toBeLessThan(1);
    });
  });

  it("fades out once the end is there, out of reach at once", async () => {
    const { user } = await openSession(long);
    transcript().scrollTop = 0;
    const button = await screen.findByRole("button", { name: "Jump to latest" });
    await animationsDone(document.body);
    await holdMotion();

    await user.click(button);

    expect(jump()).toBeNull();
    expect(button.closest("[inert]")).not.toBeNull();
    const goes = fades(120, "cubic-bezier(0.8, 0, 0.78, 1)");
    expect(movesOf(button.parentElement!)).toEqual(goes);
    expect(movesOf(band())).toEqual(goes);
    expect(getComputedStyle(button.parentElement!).visibility).toBe("visible");
    for (const each of document.getAnimations()) each.finish();
    expect(button).not.toBeVisible();
    expect(getComputedStyle(band()).pointerEvents).toBe("none");
  });
});

const bar = () => screen.getByRole("contentinfo");

/** What of the bar holds the words, on its way. */
const fading = (words: string) => {
  const found = [...bar().querySelectorAll("*")].find(
    (each) => each.textContent === words && movesOf(each).length > 0,
  );
  if (!found) throw new Error(`"${words}" does not move`);
  return found;
};

/** Ends what moves in the bar. */
const end = () => {
  for (const each of bar().getAnimations({ subtree: true })) each.finish();
};

describe("The status bar's words (#413)", () => {
  const comes = { property: "opacity", duration: 160, curve: "cubic-bezier(0, 0, 0, 1)" };
  const goes = { property: "opacity", duration: 120, curve: "cubic-bezier(0.8, 0, 0.78, 1)" };

  it("fade in, and out before others take their place", async () => {
    const { rust, user } = await openSession([]);
    await holdMotion();

    await user.type(screen.getByRole("textbox", { name: "Message" }), "Go on{Enter}");
    await waitFor(() => {
      expect(movesOf(fading("Claude: replying"))).toEqual([comes]);
    });
    end();

    rust.emit({ type: "itemAdded", turnId: "turn-1", item: approval });
    await waitFor(() => {
      expect(movesOf(fading("Claude: replying"))).toEqual([goes]);
    });
    expect(fading("Claude: replying")).toHaveAttribute("aria-hidden", "true");
    expect(bar()).not.toHaveTextContent("waiting");
    end();

    await waitFor(() => {
      expect(movesOf(fading("Claude: waiting for your answer"))).toEqual([comes]);
    });
    expect(bar()).not.toHaveTextContent("replying");
  });

  it("are there at first, and change at once with reduced motion", async () => {
    const { rust, turnId } = await replying([], { reduceMotion: "on" });
    await holdMotion();

    rust.emit({ type: "itemAdded", turnId, item: approval });

    await waitFor(() => {
      expect(bar()).toHaveTextContent("Claude: waiting for your answer");
    });
    expect(bar()).not.toHaveTextContent("replying");
  });
});

const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });

const hint = () => screen.queryByText(/^Write a message to start/);

const inTheSession = () => screen.findByRole("region", { name: "About this session" });

const frame = () => box().closest("[data-message-frame]")!.getBoundingClientRect();

/** What brings the message box along, on its way. */
const travelling = () => {
  for (let each: Element | null = box(); each; each = each.parentElement) {
    if (movesOf(each).length > 0) return each;
  }
  return null;
};

/** The welcome state with its message box written in, whose session is being started. */
async function starting(options: Options = {}, holding = ["create_session"]) {
  const rust = startSessionsRust({ reduceMotion: "off", holding, ...options });
  render(<App history={createMemoryHistory({ initialEntries: ["/"] })} />);
  await screen.findByRole("heading", { level: 1, name: /work on\?/ });
  await animationsDone(document.body);
  const user = userEvent.setup();
  await user.type(box(), "Fix the build{Enter}");
  return { rust, user };
}

describe("The message box, from the welcome state to its place in a session (#413)", () => {
  const travels = [{ property: "translate", duration: 240, curve: "cubic-bezier(0, 0, 0, 1)" }];

  it("travels there when the session starts, and the message comes in", async () => {
    const { rust } = await starting();
    const before = frame();
    await holdMotion();

    rust.release("create_session");
    await inTheSession();

    const element = travelling()!;
    expect(movesOf(element)).toEqual(travels);
    expect(frame().top).toBeCloseTo(before.top, 0);
    expect(frame().left).toBeCloseTo(before.left, 0);
    element.getAnimations()[0]!.finish();
    expect(frame().top, "it rests at the end of the window").toBeGreaterThan(before.top + 100);
    expect(window.innerHeight - frame().bottom).toBeLessThan(80);
    expect(movesOf(comingIn(await screen.findByText("Fix the build", { selector: "p" })))).toEqual(
      comesIn,
    );
  });

  it("keeps the focus, the words written since and the cursor among them", async () => {
    const { rust, user } = await starting();
    await user.keyboard("And run the tests{ArrowLeft}{ArrowLeft}");
    expect(box()).toHaveValue("And run the tests");
    const { selectionStart } = box();

    rust.release("create_session");
    await inTheSession();

    expect(box()).toHaveFocus();
    expect(box()).toHaveValue("And run the tests");
    expect(box().selectionStart).toBe(selectionStart);
    expect(box().selectionEnd).toBe(selectionStart);
    await user.keyboard("!");
    expect(box()).toHaveValue("And run the tes!ts");
    // They went along: none are left for the next session.
    expect(useDraftsStore.getState().texts).toEqual({ "session-1": "And run the tes!ts" });
  });

  it("asks for no message while the first one is on its way", async () => {
    const { rust } = await starting({}, ["send_message"]);
    await inTheSession();
    expect(hint()).toBeNull();

    rust.release("send_message", "ARD-AGT-001");

    // It was not sent, so it is asked for again, and the words are back in the box.
    await waitFor(() => {
      expect(hint()).toBeVisible();
    });
    expect(box()).toHaveValue("Fix the build");
  });

  it("is in its place at once when another session is opened, and leaves the draft", async () => {
    const rust = startSessionsRust({
      reduceMotion: "off",
      sessions: [sessionNamed("session-1", "Fix it")],
    });
    render(<App history={createMemoryHistory({ initialEntries: ["/"] })} />);
    await screen.findByRole("link", { name: /^Fix it/ });
    const user = userEvent.setup();
    await user.type(box(), "Not yet");
    await animationsDone(document.body);
    await holdMotion();

    await user.click(screen.getByRole("link", { name: /^Fix it/ }));

    await inTheSession();
    expect(travelling()).toBeNull();
    expect(box()).toHaveValue("");
    expect(window.innerHeight - frame().bottom).toBeLessThan(80);
    expect(rust.callsTo("create_session")).toEqual([]);
  });

  it("travels when a folder is opened from the welcome state too", async () => {
    startSessionsRust({ reduceMotion: "off", pickedFolder: folderProject("api", "api", true) });
    render(<App history={createMemoryHistory({ initialEntries: ["/"] })} />);
    await screen.findByRole("heading", { level: 1, name: /work on\?/ });
    await animationsDone(document.body);
    await holdMotion();
    const user = userEvent.setup();

    await user.keyboard("{Control>}o{/Control}");
    await inTheSession();

    expect(movesOf(travelling()!)).toEqual(travels);
    await waitFor(() => {
      expect(hint()).toBeVisible();
    });
  });

  it("is in its place at once with reduced motion", async () => {
    const { rust } = await starting({ reduceMotion: "on" });
    await holdMotion();

    rust.release("create_session");
    await inTheSession();

    expect(travelling()).toBeNull();
    expect(window.innerHeight - frame().bottom).toBeLessThan(80);
    expect(box()).toHaveFocus();
  });
});
