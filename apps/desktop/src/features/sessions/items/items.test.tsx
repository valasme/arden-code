import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { userEvent as browserUser } from "vitest/browser";

import type { Item, TranscriptView } from "@/ipc/bindings";
import { catchDisclosureMoves, holdMotion, movesOf } from "@/test/animations";
import { expectNoAccessibilityViolations } from "@/test/axe";

import type { AnswerHandler } from "./ApprovalItem";
import { TranscriptViewContext } from "../transcriptView";
import { turnHeadingId, TurnView } from "../TurnView";
import { ItemView } from "./ItemView";
import type { PlanHandler } from "./PlanItem";
import type { QuestionsHandler } from "./QuestionsItem";

import "@/styles/global.css";

/** A handler whose answer Rust takes. */
const taken = () => Promise.resolve("taken" as const);

/** An item as a turn draws it, in a transcript view. */
function itemTree(
  item: Item,
  streaming = false,
  onAnswer = vi.fn<AnswerHandler>(taken),
  view: TranscriptView = "normal",
) {
  return (
    <TranscriptViewContext value={view}>
      <ItemView
        item={item}
        streaming={streaming}
        agent="claude"
        onAnswer={onAnswer}
        onAnswerQuestions={vi.fn<QuestionsHandler>(taken)}
        onAnswerPlan={vi.fn<PlanHandler>(taken)}
      />
    </TranscriptViewContext>
  );
}

function renderItem(...args: Parameters<typeof itemTree>) {
  return render(itemTree(...args));
}

function approval(overrides: Partial<Extract<Item, { type: "approval" }>> = {}): Item {
  return {
    type: "approval",
    id: "turn-1-approval-7",
    toolCallId: "turn-1-toolu_1",
    action: "runCommand",
    subject: "npm test",
    detail: "Run the tests",
    rule: null,
    state: "waiting",
    ...overrides,
  };
}

const textItem = (value: string): Item => ({ type: "text", id: "text-1", text: value });
/**
 * A streaming text item, drawn the same way each time the reply grows: one tree, so React keeps the
 * item and its pace.
 */
const streamingText = (value: string) => (
  <ItemView
    item={textItem(value)}
    streaming
    agent="claude"
    onAnswer={vi.fn<AnswerHandler>(taken)}
    onAnswerQuestions={vi.fn<QuestionsHandler>(taken)}
    onAnswerPlan={vi.fn<PlanHandler>(taken)}
  />
);
const nextFrame = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => {
      resolve();
    });
  });

/**
 * Each length the item's text is drawn at from now on, until it is drawn whole: every change to
 * the page, however few frames a busy machine draws in the meantime.
 */
async function drawnLengthsUntil(container: HTMLElement, whole: number, change: () => void) {
  const lengths: number[] = [];
  const observer = new MutationObserver(() => {
    const length = container.textContent.length;
    if (lengths.at(-1) !== length) lengths.push(length);
  });
  observer.observe(container, { subtree: true, childList: true, characterData: true });
  onTestFinished(() => {
    observer.disconnect();
  });
  change();
  await waitFor(() => {
    expect(container.textContent).toHaveLength(whole);
  });
  observer.disconnect();
  return lengths;
}

describe("A reply's text as it streams (#132)", () => {
  it("shows a piece that arrives at once a few characters on every frame, then catches up", async () => {
    const { container, rerender } = render(streamingText("A hash map"));
    await screen.findByText("A hash map");
    // A piece of 50 characters arrives at once, as Claude Code can send.
    const full = "A hash map keeps each value under a key, so a lookup is quick.";

    const lengths = await drawnLengthsUntil(container, full.length, () => {
      rerender(streamingText(full));
    });
    // Not all at once, but in steps of a few characters (eight, one a frame), each longer than the
    // one before, and then all of it.
    expect(lengths[0]).toBeLessThan(full.length);
    expect(lengths.length).toBeGreaterThanOrEqual(4);
    expect(lengths.toSorted((a, b) => a - b)).toEqual(lengths);
    expect(lengths.at(-1)).toBe(full.length);
  });

  it("shows a text that is already there at once, as when a session opens mid-reply", async () => {
    const full = "A hash map keeps each value under a key, so a lookup is quick.";
    const { container } = renderItem(textItem(full), true);

    expect(container.textContent, "drawn whole the first time").toHaveLength(full.length);
  });
});

describe("Tool calls", () => {
  it.each([
    ["running", "Running…"],
    ["done", "Done"],
    ["failed", "Failed"],
  ] as const)("say when they are %s", (status, label) => {
    renderItem({
      type: "toolCall",
      id: "c",
      name: "read_file",
      input: "README.md",
      status,
      output: null,
    });

    expect(screen.getByText("read_file")).toBeVisible();
    expect(screen.getByText("README.md")).toBeVisible();
    expect(screen.getByText(label)).toBeVisible();
  });

  it("show what the tool answered once opened (ADR 0051)", async () => {
    const user = userEvent.setup();
    renderItem({
      type: "toolCall",
      id: "c",
      name: "run_command",
      input: "cargo test",
      status: "failed",
      output: "error: could not compile",
    });
    expect(screen.getByText("error: could not compile")).not.toBeVisible();

    await user.click(screen.getByText("run_command"));

    expect(screen.getByText("error: could not compile")).toBeVisible();
  });
});

/** Whether a line of text is cut short with an ellipsis rather than shown whole. */
const cutShort = (element: HTMLElement) => element.scrollWidth > element.clientWidth;

/** An edit that opens to its own lines (ADR 0073). */
const edit: Item = {
  type: "fileChange",
  id: "f",
  path: "src/main.ts",
  change: "modified",
  added: 2,
  removed: 1,
  body: {
    body: "lines",
    hunks: [
      {
        header: "@@ -1,2 +1,3 @@",
        lines: [
          { kind: "context", text: 'import { greet } from "./greet";' },
          { kind: "removed", text: 'greet("world");' },
          { kind: "added", text: "greet(name);" },
          { kind: "added", text: 'console.log("Done.");' },
        ],
      },
    ],
  },
};

describe("The lines of a reply (#409)", () => {
  const tool = { type: "toolCall", id: "tool", name: "Bash", input: "ls", status: "done" } as const;
  const file = {
    type: "fileChange",
    id: "file",
    path: "src/slider.tsx",
    change: "modified",
    added: 1,
    removed: 1,
  } as const;
  const lines: [string, Item][] = [
    ["a tool call", { ...tool, output: null }],
    ["a tool call that opens", { ...tool, output: "slider.tsx" }],
    ["a file change", { ...file, body: null }],
    ["a file change that opens", { ...file, body: { body: "tooLarge" } }],
    ["thinking", { type: "thinking", id: "thought", text: "The slider first." }],
  ];

  it.each(lines)("%s is 32px high", (_, item) => {
    const { container } = renderItem(item);

    expect(container.querySelector("[data-item]")?.getBoundingClientRect().height).toBe(32);
  });
});

describe("Transcript views (ADR 0051)", () => {
  const thinking: Item = { type: "thinking", id: "t", text: "First I will read the file." };
  const longInput = `{"command":"cargo test --workspace --all-features","description":"${"x".repeat(200)}"}`;
  const toolCall: Item = {
    type: "toolCall",
    id: "c",
    name: "Bash",
    input: longInput,
    status: "done",
    output: "test result: ok",
  };

  it("Normal folds the thinking, each tool's output and each file change's lines away", () => {
    renderItem(thinking);
    renderItem(toolCall);
    renderItem(edit);

    expect(screen.getByText("First I will read the file.")).not.toBeVisible();
    expect(screen.getByText("test result: ok")).not.toBeVisible();
    expect(screen.getByText("@@ -1,2 +1,3 @@")).not.toBeVisible();
    expect(cutShort(screen.getByText(longInput))).toBe(true);
  });

  it("Thinking opens the thinking, and keeps tools' output and file changes' lines folded", () => {
    renderItem(thinking, false, vi.fn<AnswerHandler>(taken), "thinking");
    renderItem(toolCall, false, vi.fn<AnswerHandler>(taken), "thinking");
    renderItem(edit, false, vi.fn<AnswerHandler>(taken), "thinking");

    expect(screen.getByText("First I will read the file.")).toBeVisible();
    expect(screen.getByText("test result: ok")).not.toBeVisible();
    expect(screen.getByText("@@ -1,2 +1,3 @@")).not.toBeVisible();
  });

  it("Verbose shows everything, each tool's input in full", () => {
    renderItem(thinking, false, vi.fn<AnswerHandler>(taken), "verbose");
    renderItem(toolCall, false, vi.fn<AnswerHandler>(taken), "verbose");
    renderItem(edit, false, vi.fn<AnswerHandler>(taken), "verbose");

    expect(screen.getByText("First I will read the file.")).toBeVisible();
    expect(screen.getByText("test result: ok")).toBeVisible();
    expect(screen.getByText("@@ -1,2 +1,3 @@")).toBeVisible();
    expect(cutShort(screen.getByText(longInput))).toBe(false);
  });

  it("Verbose shows a tool's output as soon as it comes back", () => {
    const running: Item = { ...toolCall, status: "running", output: null };
    const { rerender } = renderItem(running, true, vi.fn<AnswerHandler>(taken), "verbose");

    rerender(itemTree(toolCall, true, vi.fn<AnswerHandler>(taken), "verbose"));

    expect(screen.getByText("test result: ok")).toBeVisible();
  });
});

describe("File changes", () => {
  it.each([
    ["created", "Created"],
    ["modified", "Changed"],
    ["deleted", "Deleted"],
  ] as const)("say a file was %s", (change, label) => {
    renderItem({ type: "fileChange", id: "f", path: "src/main.ts", change, added: 3, removed: 1 });

    expect(screen.getByText(label)).toBeVisible();
    expect(screen.getByText("src/main.ts")).toBeVisible();
  });

  it("give the counts in words for a screen reader, not only as signs", () => {
    renderItem({
      type: "fileChange",
      id: "f",
      path: "src/main.ts",
      change: "modified",
      added: 3,
      removed: 1,
    });

    expect(screen.getByText("3 lines added, 1 lines removed")).toBeInTheDocument();
    expect(screen.getByText("+3 −1")).toHaveAttribute("aria-hidden", "true");
  });

  it("open to the lines of their own edit, each marked + or − (ADR 0073)", async () => {
    const user = userEvent.setup();
    const { container } = renderItem(edit);
    expect(screen.getByText("@@ -1,2 +1,3 @@")).not.toBeVisible();

    await user.click(screen.getByText("src/main.ts"));

    expect(screen.getByText("@@ -1,2 +1,3 @@")).toBeVisible();
    const shown = [...container.querySelectorAll("[data-line]")].map((line) => [
      line.getAttribute("data-line"),
      line.textContent,
    ]);
    expect(shown).toEqual([
      ["context", ' import { greet } from "./greet";'],
      ["removed", 'Removed −greet("world");'],
      ["added", "Added +greet(name);"],
      ["added", 'Added +console.log("Done.");'],
    ]);
    await expectNoAccessibilityViolations(container);
  });

  it("select only the chosen code in a backward selection through a reply's edit", () => {
    renderItem(edit, false, vi.fn<AnswerHandler>(taken), "verbose");

    const first = screen.getByText('import { greet } from "./greet";').lastChild!;
    const last = screen.getByText('console.log("Done.");').lastChild!;
    const selection = window.getSelection()!;
    selection.setBaseAndExtent(last, "console.log".length, first, "import ".length);
    expect(selection.toString()).toBe(
      '{ greet } from "./greet";\ngreet("world");\ngreet(name);\nconsole.log',
    );
  });

  it("let the keyboard reach a line too long to fit, to scroll it", async () => {
    const long = "x".repeat(400);
    const wide: Item = {
      ...edit,
      body: {
        body: "lines",
        hunks: [{ header: "@@ -1 +1 @@", lines: [{ kind: "added", text: long }] }],
      },
    };
    const { container } = render(
      <div style={{ width: "20rem" }}>
        {itemTree(wide, false, vi.fn<AnswerHandler>(taken), "verbose")}
      </div>,
    );

    const lines = screen.getByRole("group", { name: "src/main.ts" });
    lines.focus();
    expect(lines).toHaveFocus();
    await expectNoAccessibilityViolations(container);
  });

  it("with too many changed lines say so once opened", async () => {
    const user = userEvent.setup();
    renderItem({ ...edit, added: 3000, body: { body: "tooLarge" } });

    await user.click(screen.getByText("src/main.ts"));

    expect(screen.getByText("Too much changed to show.")).toBeVisible();
  });

  it("without lines, as a notebook edit or one saved before lines were kept, do not open", () => {
    renderItem({ ...edit, body: null });

    expect(screen.getByText("src/main.ts")).toBeVisible();
    expect(screen.queryByRole("group")).toBeNull();
  });
});

describe("Thinking", () => {
  it.each(["normal", "thinking", "verbose"] as const)(
    "never opens an empty thought in %s",
    (view) => {
      const item = { type: "thinking", id: "t" } as const;
      const tree = (streaming: boolean, text: string) =>
        itemTree({ ...item, text }, streaming, undefined, view);
      const { container, rerender } = render(tree(true, ""));
      expect(screen.getByText("Thinking…")).toBeVisible();
      expect(container.querySelector("details")).toBeNull();
      rerender(tree(true, "The user wants me to"));
      expect(container.querySelector("details")?.open).toBe(view !== "normal");
      rerender(tree(false, " "));
      expect(container).toBeEmptyDOMElement();
    },
  );

  it("is folded away until it is opened", async () => {
    const user = userEvent.setup();
    renderItem({ type: "thinking", id: "t", text: "First I will read the file." });
    const note = screen.getByText("Thinking").closest("details");
    expect(note).not.toHaveAttribute("open");
    expect(screen.getByText("First I will read the file.")).not.toBeVisible();

    await user.click(screen.getByText("Thinking"));

    expect(note).toHaveAttribute("open");
    expect(screen.getByText("First I will read the file.")).toBeVisible();
  });

  it("says it is still going while the reply streams", () => {
    renderItem({ type: "thinking", id: "t", text: "Hmm" }, true);

    expect(screen.getByText("Thinking…")).toBeVisible();
  });
});

/** The different values in a computed list, such as one duration for each property. */
function distinct(list: string) {
  return [...new Set(list.split(/,\s*(?![^(]*\))/))];
}

/** How tall a disclosure's content is drawn right now, in pixels: it grows while it opens. */
function drawnHeight(details: Element) {
  return Number.parseFloat(getComputedStyle(details, "::details-content").height);
}

function thinkingNote() {
  const note = screen.getByText("Thinking").closest("details");
  if (!note) throw new Error("the thinking is not a disclosure");
  return note;
}

describe("A disclosure", () => {
  afterEach(() => {
    document.documentElement.removeAttribute("data-motion");
  });

  it("opens to its height in 160ms and closes in 120ms when the person opens and closes it", async () => {
    renderItem({ type: "thinking", id: "t", text: "First I will read the file." });
    const note = thinkingNote();
    // Each move is ended here, not waited for: a busy machine can draw it later than a set wait.
    const moves = await catchDisclosureMoves();

    expect(drawnHeight(note), "folded, it has no height").toBe(0);
    // Clicked in this task, so what is drawn next is the move's first frame.
    screen.getByText("Thinking").click();

    const opening = getComputedStyle(note, "::details-content");
    expect(distinct(opening.transitionDuration)).toEqual(["0.16s"]);
    expect(distinct(opening.transitionTimingFunction)).toEqual(["cubic-bezier(0, 0, 0, 1)"]);
    expect(drawnHeight(note), "it starts from nothing").toBe(0);
    const growing = await moves.next();
    expect(growing.duration).toBe(160);
    await growing.end();
    const height = drawnHeight(note);
    expect(height, "and grows to its content").toBeGreaterThan(0);
    await expectNoAccessibilityViolations(document.body);

    screen.getByText("Thinking").click();

    const closing = getComputedStyle(note, "::details-content");
    expect(distinct(closing.transitionDuration)).toEqual(["0.12s"]);
    expect(distinct(closing.transitionTimingFunction)).toEqual(["cubic-bezier(0.8, 0, 0.78, 1)"]);
    expect(drawnHeight(note), "it starts from its height").toBe(height);
    const folding = await moves.next();
    expect(folding.duration).toBe(120);
    await folding.end();
    expect(drawnHeight(note), "and folds away").toBe(0);
  });

  it("moves when opened with Enter and closed with Space", async () => {
    renderItem({ type: "thinking", id: "t", text: "First I will read the file." });
    const note = thinkingNote();
    screen.getByText("Thinking").focus();

    // Real key presses: a summary opens and closes by its own activation, which only the browser runs.
    await browserUser.keyboard("{Enter}");

    expect(note).toHaveAttribute("open");
    expect(note).toHaveAttribute("data-disclosure", "moving");
    expect(distinct(getComputedStyle(note, "::details-content").transitionDuration)).toEqual([
      "0.16s",
    ]);

    await browserUser.keyboard("[Space]");

    expect(note).not.toHaveAttribute("open");
    expect(distinct(getComputedStyle(note, "::details-content").transitionDuration)).toEqual([
      "0.12s",
    ]);
  });

  it("shows as it is when the transcript view changes to Verbose and back", async () => {
    const item: Item = { type: "thinking", id: "t", text: "First I will read the file." };
    const view = (transcript: TranscriptView) =>
      itemTree(item, false, vi.fn<AnswerHandler>(taken), transcript);
    const { rerender } = render(view("normal"));
    const note = thinkingNote();
    expect(drawnHeight(note), "folded, it has no height").toBe(0);
    // The page's animation clock stops: a move that started would hold the content at its start.
    await catchDisclosureMoves();

    rerender(view("verbose"));

    expect(note).toHaveAttribute("open");
    const height = drawnHeight(note);
    expect(height, "open at its full height at once").toBeGreaterThan(0);
    await nextFrame();
    await nextFrame();
    expect(drawnHeight(note), "and stays so: it did not move").toBe(height);

    rerender(view("normal"));

    expect(note).not.toHaveAttribute("open");
    expect(drawnHeight(note), "folded at once").toBe(0);
  });

  it("shows as it is when a session opens in a view that opens it", () => {
    renderItem(
      { type: "thinking", id: "t", text: "First I will read the file." },
      false,
      vi.fn<AnswerHandler>(taken),
      "thinking",
    );

    expect(drawnHeight(thinkingNote())).toBeGreaterThan(0);
  });

  it("opens at once with reduced motion", async () => {
    document.documentElement.dataset["motion"] = "reduce";
    const user = userEvent.setup();
    renderItem({ type: "thinking", id: "t", text: "First I will read the file." });
    const note = thinkingNote();

    await user.click(screen.getByText("Thinking"));

    const durations = getComputedStyle(note, "::details-content").transitionDuration.split(",");
    for (const duration of durations) expect(Number.parseFloat(duration)).toBeLessThan(0.001);
  });
});

describe("Errors and status markers", () => {
  it("shows what went wrong, labeled as an error", () => {
    renderItem({ type: "error", id: "e", message: "The file is read-only." });

    const error = screen.getByText("The file is read-only.", { exact: false });
    expect(within(error).getByText("Error:")).toBeVisible();
  });

  it.each([
    ["started", "The agent started working"],
    ["stopped", "You stopped the reply"],
  ] as const)("say when the reply %s", (kind, text) => {
    renderItem({ type: "status", id: "s", kind });

    expect(screen.getByText(text)).toBeVisible();
  });

  it.each([
    [{ kind: "added", folder: "C:\\Shared" }, "Added C:\\Shared"],
    [{ kind: "removed", folder: "C:\\Shared" }, "Removed C:\\Shared"],
    [{ kind: "moved", project: "my-app" }, "Moved to my-app"],
    [
      { kind: "notFound", folder: "E:\\Drive" },
      "E:\\Drive wasn't found, so the agent works without it this time",
    ],
  ] as const)("say how the session's folders changed: %o", (change, text) => {
    renderItem({ type: "folders", id: "f", change });

    expect(screen.getByText(text)).toBeVisible();
  });
});

describe("Approval requests", () => {
  it("say what the agent wants to do, with the details to decide by", () => {
    renderItem(approval());

    const card = screen.getByRole("group", { name: "Claude wants to run a command" });
    expect(within(card).getByText("npm test")).toBeVisible();
    expect(within(card).getByText("Run the tests")).toBeVisible();
    expect(within(card).getByRole("button", { name: "Allow" })).toBeVisible();
    expect(within(card).getByRole("button", { name: "Deny" })).toBeVisible();
    expect(
      within(card).queryByRole("button", { name: "Always allow" }),
      "no rule was suggested",
    ).toBeNull();
  });

  it.each([
    ["editFile", "Claude wants to edit a file"],
    ["createFile", "Claude wants to create a file"],
    ["openPage", "Claude wants to open a web page"],
    ["searchWeb", "Claude wants to search the web"],
    ["useTool", "Claude wants to use a tool"],
  ] as const)("name %s in Arden Code's words", (action, heading) => {
    renderItem(approval({ action }));

    expect(screen.getByRole("group", { name: heading })).toBeVisible();
  });

  it.each([
    ["runCommand", "Run the tests"],
    ["openPage", "Find the price of the plan"],
  ] as const)("say in the app's own font what %s is for (#409)", (action, detail) => {
    renderItem(approval({ action, detail }));

    expect(getComputedStyle(screen.getByText(detail)).fontFamily).toMatch(/^"?Inter/);
  });

  it.each(["editFile", "createFile", "useTool"] as const)(
    "show what %s would write as code",
    (action) => {
      renderItem(approval({ action, detail: "- old line" }));

      expect(getComputedStyle(screen.getByText("- old line")).fontFamily).toMatch(/^"?Cascadia/);
    },
  );

  it("offer Always allow, with the rule it remembers, when the agent suggests one", () => {
    renderItem(approval({ rule: "Bash(npm test:*)" }));

    expect(screen.getByRole("button", { name: "Always allow" })).toBeVisible();
    expect(screen.getByText(/Bash\(npm test:\*\)/u)).toBeVisible();
  });

  it.each([
    ["Allow", "allow"],
    ["Always allow", "alwaysAllow"],
    ["Deny", "deny"],
  ] as const)("hand %s back", async (button, answer) => {
    const user = userEvent.setup();
    const onAnswer = vi.fn<AnswerHandler>(taken);
    renderItem(approval({ rule: "Bash(npm test:*)" }), true, onAnswer);

    await user.click(screen.getByRole("button", { name: button }));

    expect(onAnswer).toHaveBeenCalledWith("turn-1-approval-7", answer);
  });

  it.each([
    ["allowed", "You allowed"],
    ["alwaysAllowed", "You always allowed"],
    ["denied", "You denied"],
    ["cancelled", "No answer was needed"],
  ] as const)("fold to a quiet line once %s", (state, line) => {
    renderItem(approval({ state }));

    expect(screen.getByText(line)).toBeVisible();
    expect(screen.getByText("npm test")).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("Run the tests"), "the details fold away").toBeNull();
  });
});

const planOf = (text: string): Item => ({
  type: "plan",
  id: "turn-1-plan-r1",
  toolCallId: null,
  plan: text,
  feedback: null,
  state: "waiting",
});

describe("A plan (#324)", () => {
  it("scrolls a long plan in a region the keyboard reaches, named for it", async () => {
    const user = userEvent.setup();
    const steps = Array.from({ length: 60 }, (_, index) => `${index + 1}. Step ${index + 1}`);
    renderItem(planOf(steps.join("\n")));

    const region = await screen.findByRole("group", { name: "Claude's plan" });
    await waitFor(() => {
      expect(region.scrollHeight).toBeGreaterThan(region.clientHeight);
    });
    await user.tab();
    expect(region).toHaveFocus();
    // A real key press, which the browser itself scrolls with.
    await browserUser.keyboard("{End}");
    await waitFor(() => {
      expect(region.scrollTop).toBeGreaterThan(0);
    });
  });

  it("keeps a short plan out of the tab order, with nothing to scroll", async () => {
    const user = userEvent.setup();
    renderItem(planOf("1. Read the build script\n2. Fix the path"));

    const region = await screen.findByRole("group", { name: "Claude's plan" });
    await user.tab();

    expect(region).not.toHaveFocus();
    expect(screen.getByRole("button", { name: "Start, accepting edits" })).toHaveFocus();
  });
});

/**
 * Every kind of item, keyed by its type, so a new kind does not compile until it is here (F-379),
 * each in the states that change what it is called, what takes the focus or what is said.
 */
const everyKind: { [Type in Item["type"]]: Extract<Item, { type: Type }>[] } = {
  text: [
    {
      type: "text",
      id: "text",
      text: "# A title\n\nWith `code` and a [link](https://example.com).",
    },
  ],
  thinking: [{ type: "thinking", id: "thinking", text: "Thinking it over." }],
  toolCall: [
    {
      type: "toolCall",
      id: "tool-failed",
      name: "run_command",
      input: "cargo test",
      status: "failed",
      output: "no",
    },
    {
      type: "toolCall",
      id: "tool-running",
      name: "read_file",
      input: "a.txt",
      status: "running",
      output: null,
    },
    {
      type: "toolCall",
      id: "tool-done",
      name: "read_file",
      input: "b.txt",
      status: "done",
      output: "b",
    },
  ],
  fileChange: [
    {
      type: "fileChange",
      id: "file-deleted",
      path: "a.txt",
      change: "deleted",
      added: 0,
      removed: 4,
    },
    {
      type: "fileChange",
      id: "file-lines",
      path: "b.txt",
      change: "modified",
      added: 1,
      removed: 1,
      body: {
        body: "lines",
        hunks: [
          {
            header: "@@ -1 +1 @@",
            lines: [
              { kind: "removed", text: "a" },
              { kind: "added", text: "b" },
            ],
          },
        ],
      },
    },
  ],
  error: [
    { type: "error", id: "error-agent", message: "It broke." },
    { type: "error", id: "error-known", message: "", code: "ARD-AGT-013" },
    { type: "error", id: "error-unreadable", message: "not a list", code: "ARD-AGT-040" },
  ],
  status: [
    { type: "status", id: "status-started", kind: "started" },
    { type: "status", id: "status-stopped", kind: "stopped" },
    { type: "status", id: "status-new", kind: "newConversation" },
  ],
  approval: (
    ["waiting", "allowed", "alwaysAllowed", "allowedAndAddedFolder", "denied", "cancelled"] as const
  ).map((state) => ({
    type: "approval" as const,
    id: `approval-${state}`,
    toolCallId: null,
    action: "editFile" as const,
    subject: "src/a.ts",
    detail: "- a\n+ b",
    rule: "Edit",
    folder: state === "allowedAndAddedFolder" ? String.raw`C:\Work\shared` : null,
    state,
  })),
  questions: (["waiting", "answered", "cancelled"] as const).map((state) => ({
    type: "questions" as const,
    id: `questions-${state}`,
    toolCallId: null,
    questions: [
      {
        header: "Library",
        question: "Which library?",
        options: [{ label: "React", description: "The one in use" }],
        multiSelect: false,
      },
    ],
    answers: state === "answered" ? [{ question: "Which library?", answer: "React" }] : [],
    state,
  })),
  plan: (
    ["waiting", "startedAcceptingEdits", "startedAskingFirst", "keptPlanning", "cancelled"] as const
  ).map((state) => ({
    type: "plan" as const,
    id: `plan-${state}`,
    toolCallId: null,
    plan: "1. Read\n2. Write",
    feedback: state === "keptPlanning" ? "Smaller steps" : null,
    state,
  })),
  folders: [
    { type: "folders", id: "folders-added", change: { kind: "added", folder: "/work/shared" } },
    { type: "folders", id: "folders-removed", change: { kind: "removed", folder: "/work/docs" } },
    { type: "folders", id: "folders-moved", change: { kind: "moved", project: "app" } },
    { type: "folders", id: "folders-missing", change: { kind: "notFound", folder: "/work/gone" } },
  ],
};

describe("Every kind of item", () => {
  it.each(["normal", "verbose"] as const)(
    "has no accessibility violations in a turn, in the %s view",
    async (view) => {
      const items = Object.values(everyKind).flat();
      const { container } = render(
        <QueryClientProvider client={new QueryClient()}>
          <TranscriptViewContext value={view}>
            <main>
              <h1>A session</h1>
              <article aria-labelledby={turnHeadingId("turn-1")}>
                <TurnView
                  turn={{
                    id: "turn-1",
                    prompt: "Fix the build",
                    origin: { kind: "message" },
                    startedAt: "2026-10-02T09:30:00Z",
                    status: "done",
                    canRewind: false,
                    items,
                  }}
                  agent="claude"
                  onAnswer={vi.fn<AnswerHandler>(taken)}
                  onAnswerQuestions={vi.fn<QuestionsHandler>(taken)}
                  onAnswerPlan={vi.fn<PlanHandler>(taken)}
                  onSaveUnreadable={vi.fn<(turnId: string) => void>()}
                />
              </article>
            </main>
          </TranscriptViewContext>
        </QueryClientProvider>,
      );

      expect(screen.getByRole("article", { name: /^Fix the build, / })).toBeInTheDocument();
      await expectNoAccessibilityViolations(container);
    },
  );
});

describe("Headings in a turn (F-173, F-309)", () => {
  it("are the turn's h2, then You and the agent, then the reply's own from h4 down", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TurnView
          turn={{
            id: "turn-1",
            prompt: "Fix the build\nand the tests",
            origin: { kind: "message" },
            startedAt: "2026-10-02T09:30:00Z",
            status: "done",
            canRewind: false,
            items: [{ type: "text", id: "t", text: "# Plan\n\n## Steps\n\n### First" }],
          }}
          agent="claude"
          onAnswer={vi.fn<AnswerHandler>(taken)}
          onAnswerQuestions={vi.fn<QuestionsHandler>(taken)}
          onAnswerPlan={vi.fn<PlanHandler>(taken)}
        />
      </QueryClientProvider>,
    );

    expect(
      screen.getAllByRole("heading").map((heading) => [heading.tagName, heading.textContent]),
    ).toEqual([
      ["H2", expect.stringMatching(/^Fix the build, .+/)],
      ["H3", "You"],
      ["H3", "Claude"],
      ["H4", "Plan"],
      ["H5", "Steps"],
      ["H6", "First"],
    ]);
    // Each is still drawn at the size it was written at.
    expect(screen.getByRole("heading", { name: "Plan" })).toHaveClass("text-xl");
  });
});

describe("A line that opens (F-310)", () => {
  it.each([
    ["a tool's output", everyKind.toolCall[2]!],
    ["a file's lines", everyKind.fileChange[1]!],
    ["thinking", everyKind.thinking[0]!],
  ])("shows a mark that turns as %s opens", async (_, item) => {
    const user = userEvent.setup();
    const { container } = renderItem(item);
    const summary = container.querySelector("summary")!;
    const chevron = summary.querySelector("[data-chevron]")!;
    expect(chevron).toBeVisible();
    expect(getComputedStyle(chevron).rotate).toBe("none");
    await holdMotion();

    await user.click(summary);

    const turn = { property: "rotate", duration: 160, curve: "cubic-bezier(0, 0, 0, 1)" };
    expect(movesOf(chevron)).toEqual([turn]);
    expect(getComputedStyle(chevron).rotate, "it starts from where it was").toBe("0deg");
    for (const move of chevron.getAnimations()) move.finish();
    expect(getComputedStyle(chevron).rotate).toBe("90deg");

    await user.click(summary);
    expect(movesOf(chevron)).toEqual([
      { property: "rotate", duration: 120, curve: "cubic-bezier(0.8, 0, 0.78, 1)" },
    ]);
  });

  it("shows its mark turned at once when the transcript view opens the line", async () => {
    const item = everyKind.thinking[0]!;
    const view = (transcript: TranscriptView) =>
      itemTree(item, false, vi.fn<AnswerHandler>(taken), transcript);
    const { container, rerender } = render(view("normal"));
    const chevron = container.querySelector("[data-chevron]")!;
    expect(getComputedStyle(chevron).rotate).toBe("none");
    await holdMotion();

    rerender(view("verbose"));

    expect(getComputedStyle(chevron).rotate).toBe("90deg");
    expect(movesOf(chevron)).toEqual([]);
  });

  it("is not shown on a line that does not open", () => {
    const { container } = renderItem(everyKind.toolCall[1]!);
    expect(container.querySelector("[data-chevron]")).toBeNull();
  });
});

describe("A card the person answered (F-184)", () => {
  it.each([
    ["an approval request", everyKind.approval[0]!, everyKind.approval[1]!, "Allow"],
    ["a plan", everyKind.plan[0]!, everyKind.plan[1]!, "Start, accepting edits"],
  ] as const)(
    "gives the focus to the line that says what was decided, when %s folds",
    async (_, waiting, answered, button) => {
      const user = userEvent.setup();
      const { rerender } = renderItem(waiting);
      const control = screen.getAllByRole("button", { name: button })[0]!;
      await user.click(control);
      expect(control).toHaveFocus();

      rerender(itemTree(answered));

      const line = document.querySelector(`[data-item="${answered.type}"]`);
      expect(line).toHaveFocus();
    },
  );

  it("leaves the focus where it is when it was not in the card", async () => {
    const { rerender } = render(
      <>
        <button type="button">Elsewhere</button>
        {itemTree(everyKind.approval[0]!)}
      </>,
    );
    screen.getByRole("button", { name: "Elsewhere" }).focus();

    rerender(
      <>
        <button type="button">Elsewhere</button>
        {itemTree(everyKind.approval[1]!)}
      </>,
    );

    expect(screen.getByRole("button", { name: "Elsewhere" })).toHaveFocus();
  });
});
