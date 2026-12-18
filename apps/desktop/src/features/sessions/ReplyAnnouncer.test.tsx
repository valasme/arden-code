import { act, render, screen } from "@testing-library/react";

import type { Turn } from "@/ipc/bindings";

import { ANNOUNCE_INTERVAL_MS } from "./announce";
import { ReplyAnnouncer } from "./ReplyAnnouncer";

function turnWith(text: string, status: Turn["status"] = "running"): Turn {
  return {
    id: "turn-1",
    prompt: "hi",
    origin: { kind: "message" },
    startedAt: "2026-09-30T14:05:10Z",
    status,
    canRewind: false,
    items: [
      { type: "thinking", id: "thought", text: "Secret reasoning that is never read aloud." },
      { type: "text", id: "text", text },
    ],
  };
}

const region = () => screen.getByRole("status");

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Lets time pass, and React settle. */
async function wait(milliseconds: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

describe("Announcing a reply to screen readers", () => {
  it("is a polite live region that says nothing until there is something to say", () => {
    render(<ReplyAnnouncer agent="claude" turn={undefined} />);

    expect(region()).toHaveAttribute("aria-live", "polite");
    expect(region()).toHaveTextContent("");
  });

  it("says the complete sentences of a streaming reply, once every few seconds and no more often", async () => {
    const { rerender } = render(
      <ReplyAnnouncer agent="claude" turn={turnWith("First sentence. Second")} />,
    );

    await wait(ANNOUNCE_INTERVAL_MS - 100);
    expect(region()).toHaveTextContent("");

    await wait(200);
    expect(region()).toHaveTextContent("First sentence.");

    // Words that arrive in between are held until the next time.
    rerender(
      <ReplyAnnouncer
        agent="claude"
        turn={turnWith("First sentence. Second one. Third one. Fou")}
      />,
    );
    await wait(ANNOUNCE_INTERVAL_MS / 2);
    expect(region()).toHaveTextContent("First sentence.");

    await wait(ANNOUNCE_INTERVAL_MS);
    expect(region()).toHaveTextContent("Second one. Third one.");
    expect(region()).not.toHaveTextContent("First sentence.");
  });

  it("never reads the thinking, and does not repeat what it has already said", async () => {
    const { rerender } = render(
      <ReplyAnnouncer agent="claude" turn={turnWith("One thing. And")} />,
    );
    await wait(ANNOUNCE_INTERVAL_MS + 100);
    expect(region()).toHaveTextContent("One thing.");
    expect(region()).not.toHaveTextContent("Secret reasoning");

    rerender(<ReplyAnnouncer agent="claude" turn={turnWith("One thing. And half of another")} />);
    await wait(ANNOUNCE_INTERVAL_MS * 2);

    expect(region()).toHaveTextContent("One thing.");
  });

  it("says the same words again when they come again (F-489)", async () => {
    const { rerender } = render(<ReplyAnnouncer agent="claude" turn={turnWith("Yes. ")} />);
    rerender(<ReplyAnnouncer agent="claude" turn={turnWith("Yes. Yes. ")} />);
    await wait(ANNOUNCE_INTERVAL_MS + 100);
    expect(region().textContent).toBe("Yes.");
    const first = region().firstElementChild;

    rerender(<ReplyAnnouncer agent="claude" turn={turnWith("Yes. Yes. More")} />);
    await wait(ANNOUNCE_INTERVAL_MS);

    // A live region says what is added to it: the same words, added anew, are said again.
    expect(region().textContent).toBe("Yes.");
    expect(region().firstElementChild).not.toBeNull();
    expect(region().firstElementChild).not.toBe(first);
  });

  it("says a sentence once the reply moved on to a tool, without waiting for more words", async () => {
    const reading: Turn = {
      ...turnWith("Let me read the file."),
      items: [
        { type: "text", id: "text", text: "Let me read the file." },
        {
          type: "toolCall",
          id: "call",
          name: "read_file",
          input: "README.md",
          status: "running",
          output: null,
        },
      ],
    };
    render(<ReplyAnnouncer agent="claude" turn={reading} />);
    await wait(ANNOUNCE_INTERVAL_MS + 100);

    expect(region()).toHaveTextContent("Let me read the file.");
  });

  it("says the rest when the reply is over, and that it is over", async () => {
    const { rerender } = render(
      <ReplyAnnouncer agent="claude" turn={turnWith("First. The last words")} />,
    );
    await wait(ANNOUNCE_INTERVAL_MS + 100);

    rerender(<ReplyAnnouncer agent="claude" turn={turnWith("First. The last words", "done")} />);
    await wait(10);

    expect(region()).toHaveTextContent("The last words Reply finished.");
  });

  it.each([
    ["failed", "Reply failed."],
    ["stopped", "Reply stopped."],
  ] as const)("says when the reply %s", async (status, words) => {
    const { rerender } = render(<ReplyAnnouncer agent="claude" turn={turnWith("Some text.")} />);
    await wait(ANNOUNCE_INTERVAL_MS + 100);

    rerender(<ReplyAnnouncer agent="claude" turn={turnWith("Some text.", status)} />);
    await wait(10);

    expect(region()).toHaveTextContent(words);
  });

  it("says an approval request at once, without waiting for the next time", async () => {
    const asking: Turn = {
      ...turnWith(""),
      items: [
        {
          type: "approval",
          id: "turn-1-approval-1",
          toolCallId: null,
          action: "runCommand",
          subject: "npm test",
          detail: null,
          rule: null,
          state: "waiting",
        },
      ],
    };
    render(<ReplyAnnouncer agent="claude" turn={asking} />);
    await wait(10);

    expect(region()).toHaveTextContent("Claude wants to run a command: npm test");
  });

  it("says Claude's questions at once", async () => {
    const asking: Turn = {
      ...turnWith(""),
      items: [
        {
          type: "questions",
          id: "turn-1-questions-1",
          toolCallId: null,
          questions: [
            {
              header: "Library",
              question: "Which library should the app use?",
              options: [],
              multiSelect: false,
            },
          ],
          answers: [],
          state: "waiting",
        },
      ],
    };
    render(<ReplyAnnouncer agent="claude" turn={asking} />);
    await wait(10);

    expect(region()).toHaveTextContent("Claude asks you: Which library should the app use?");
  });

  it("says nothing about a session that was opened with its replies already over", async () => {
    render(<ReplyAnnouncer agent="claude" turn={turnWith("Old reply.", "done")} />);

    await wait(ANNOUNCE_INTERVAL_MS * 3);

    expect(region()).toHaveTextContent("");
  });
});

describe("Announcing a turn the agent started by itself (ADR 0077)", () => {
  const started: Turn = {
    id: "turn-2",
    prompt: "",
    origin: { kind: "backgroundWork", summaries: ["The tests passed."] },
    startedAt: "2026-09-30T14:06:00Z",
    status: "running",
    canRewind: false,
    items: [],
  };

  it("says at once that background work finished and the agent replies", () => {
    const { rerender } = render(<ReplyAnnouncer agent="claude" turn={turnWith("Done.", "done")} />);
    expect(region()).toHaveTextContent("");

    rerender(<ReplyAnnouncer agent="claude" turn={started} />);

    expect(region()).toHaveTextContent("Background work finished. Claude is replying.");
  });

  it("says nothing of the start of a reply to the person's message", () => {
    render(<ReplyAnnouncer agent="claude" turn={turnWith("")} />);

    expect(region()).toHaveTextContent("");
  });

  it("says nothing of a turn the agent started by itself that had ended when the session opened", () => {
    render(<ReplyAnnouncer agent="claude" turn={{ ...started, status: "done" }} />);

    expect(region()).toHaveTextContent("");
  });
});
