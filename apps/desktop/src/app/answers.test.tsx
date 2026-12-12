import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";

import type { Item } from "@/ipc/bindings";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

const request: Extract<Item, { type: "approval" }> = {
  type: "approval",
  id: "turn-1-approval-1",
  toolCallId: null,
  action: "runCommand",
  subject: "npm test",
  detail: "Run the tests",
  rule: "Bash(npm test:*)",
  folder: null,
  state: "waiting",
};

const plan: Extract<Item, { type: "plan" }> = {
  type: "plan",
  id: "turn-1-plan-r1",
  toolCallId: null,
  plan: "1. Read the build script\n2. Fix the path",
  feedback: null,
  state: "waiting",
};

const asking: Extract<Item, { type: "questions" }> = {
  type: "questions",
  id: "turn-1-questions-1",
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
};

/** What a card says when its answer did not reach the agent. */
const notDelivered = "Your answer did not reach the agent.";

/** A Claude session whose reply runs and shows `item`, waiting for the person. */
async function waitingFor(item: Item, holding: string[] = []) {
  const user = userEvent.setup();
  const rust = startSessionsRust({
    sessions: [sessionNamed("session-1", null, "playground", "claude")],
    holding,
  });
  render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
  await user.type(await screen.findByRole("textbox", { name: "Message" }), "Fix the build{Enter}");
  await screen.findByText("Claude is replying…");
  rust.emit({ type: "itemAdded", turnId: "turn-1", item });
  return { rust, user };
}

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("An answer that did not reach the agent (#292)", () => {
  it("leaves the approval request answerable, saying why beside its buttons", async () => {
    const { rust, user } = await waitingFor(request, ["answer_approval"]);
    const card = await screen.findByRole("group", { name: "Claude wants to run a command" });

    await user.click(within(card).getByRole("button", { name: "Allow" }));
    // While the answer is on its way, it is not given twice.
    expect(within(card).getByRole("button", { name: "Deny" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    rust.release("answer_approval", "ARD-AGT-041");

    expect(await within(card).findByRole("alert")).toHaveTextContent(notDelivered);
    expect(within(card).getByRole("button", { name: "Allow" })).not.toHaveAttribute(
      "aria-disabled",
    );
    await user.click(within(card).getByRole("button", { name: "Allow" }));
    expect(rust.callsTo("answer_approval")).toHaveLength(2);
  });

  it("leaves the plan answerable, saying why beside its buttons", async () => {
    const { rust, user } = await waitingFor(plan, ["answer_plan"]);
    const card = await screen.findByRole("group", { name: "Claude has a plan" });

    await user.click(within(card).getByRole("button", { name: "Start, accepting edits" }));
    expect(within(card).getByRole("button", { name: "Start, asking first" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    rust.release("answer_plan", "ARD-AGT-041");

    expect(await within(card).findByRole("alert")).toHaveTextContent(notDelivered);
    expect(
      within(card).getByRole("button", { name: "Start, accepting edits" }),
    ).not.toHaveAttribute("aria-disabled");
  });

  it("leaves the questions answerable, with what was chosen, saying why beside Send", async () => {
    const { rust, user } = await waitingFor(asking, ["answer_questions"]);
    const card = await screen.findByRole("form", { name: "Claude asks you" });

    await user.click(within(card).getByRole("radio", { name: "Vue" }));
    await user.click(within(card).getByRole("button", { name: "Send answers" }));
    rust.release("answer_questions", "ARD-AGT-041");

    expect(await within(card).findByRole("alert")).toHaveTextContent(notDelivered);
    expect(within(card).getByRole("radio", { name: "Vue" })).toBeChecked();
    expect(within(card).getByRole("button", { name: "Send answers" })).not.toHaveAttribute(
      "aria-disabled",
    );
  });

  it("keeps the focus on the button pressed while the answer waits, to press it again", async () => {
    const { rust, user } = await waitingFor(request, ["answer_approval"]);
    const card = await screen.findByRole("group", { name: "Claude wants to run a command" });
    const allow = within(card).getByRole("button", { name: "Allow" });
    allow.focus();

    await user.keyboard("{Enter}");
    expect(allow).toHaveFocus();
    // Pressed again while the answer is on its way, it does nothing.
    await user.keyboard("{Enter}");
    rust.release("answer_approval", "ARD-AGT-041");
    await within(card).findByRole("alert");

    expect(rust.callsTo("answer_approval")).toHaveLength(1);
    expect(allow).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(rust.callsTo("answer_approval")).toHaveLength(2);
  });

  it("keeps the focus on Send while the answers wait, to send them again", async () => {
    const { rust, user } = await waitingFor(asking, ["answer_questions"]);
    const card = await screen.findByRole("form", { name: "Claude asks you" });
    await user.click(within(card).getByRole("radio", { name: "Vue" }));
    const send = within(card).getByRole("button", { name: "Send answers" });
    send.focus();

    await user.keyboard("{Enter}");
    expect(send).toHaveFocus();
    rust.release("answer_questions", "ARD-AGT-041");
    await within(card).findByRole("alert");

    expect(send).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(rust.callsTo("answer_questions")).toHaveLength(2);
  });

  it("is not shown once the answer is sent again and taken", async () => {
    const { rust, user } = await waitingFor(request, ["answer_approval"]);
    const card = await screen.findByRole("group", { name: "Claude wants to run a command" });
    await user.click(within(card).getByRole("button", { name: "Allow" }));
    rust.release("answer_approval", "ARD-AGT-041");
    await within(card).findByRole("alert");

    await user.click(within(card).getByRole("button", { name: "Allow" }));

    await waitFor(() => {
      expect(within(card).queryByRole("alert")).toBeNull();
    });
  });
});

describe("An approval request's buttons (#292)", () => {
  it("say first what Always allow remembers, and Always allow refers to it", async () => {
    await waitingFor(request);
    const card = await screen.findByRole("group", { name: "Claude wants to run a command" });

    const rule = within(card).getByText(/Bash\(npm test:\*\)/);
    const always = within(card).getByRole("button", { name: "Always allow" });
    expect(always).toHaveAccessibleDescription(rule.textContent);
    expect(rule.compareDocumentPosition(always) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("A turn that failed (#292)", () => {
  it("needs no answer to what still waited in it", async () => {
    const { rust } = await waitingFor(request);
    await screen.findByRole("group", { name: "Claude wants to run a command" });

    rust.emit({ type: "failed", turnId: "turn-1" });

    expect(await screen.findByText("No answer was needed")).toBeVisible();
    expect(screen.queryByRole("group", { name: "Claude wants to run a command" })).toBeNull();
  });
});
