import { createMemoryHistory } from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { page } from "vitest/browser";
import { z } from "zod";

import type { Catalog, Session } from "@/ipc/bindings";
import { useLayoutStore } from "@/state/layout";
import { useOverlayStore } from "@/state/overlays";
import { useSideQuestionsStore } from "@/state/sideQuestions";
import { expectNoAccessibilityViolations } from "@/test/axe";
import { sessionNamed, startSessionsRust } from "@/test/sessions";

import { App } from "./App";

import "@/styles/global.css";

const catalog: Catalog = { terminalCommands: [], models: [], commands: [] };

function claudeSession(): Session {
  return {
    ...sessionNamed("session-1", "Remember a word", "playground", "claude"),
    turns: [
      {
        id: "turn-1",
        prompt: "Remember PINEAPPLE",
        origin: { kind: "message" },
        startedAt: "2026-10-03T09:00:00Z",
        status: "done",
        canRewind: false,
        items: [{ type: "text", id: "turn-1-text", text: "OK." }],
      },
    ],
  };
}

async function open(options: Parameters<typeof startSessionsRust>[0] = {}) {
  const rust = startSessionsRust({ sessions: [claudeSession()], catalog, ...options });
  const user = userEvent.setup();
  render(<App history={createMemoryHistory({ initialEntries: ["/session/session-1"] })} />);
  const box = await screen.findByRole("textbox", { name: "Message" });
  await screen.findByRole("button", { name: /^Model:/ });
  return { rust, user, box };
}

/** Asks side questions one after another, each answered before the next is asked. */
async function askAndAnswer(
  { rust, user, box }: Awaited<ReturnType<typeof open>>,
  pairs: readonly (readonly [string, string])[],
) {
  await pairs.reduce(async (before, [question, answer]) => {
    await before;
    await user.type(box, `/btw ${question}{Enter}`);
    rust.emitSide({ type: "text", text: answer });
    rust.emitSide({ type: "finished" });
  }, Promise.resolve());
}

beforeEach(async () => {
  await page.viewport(1280, 800);
  useLayoutStore.setState(useLayoutStore.getInitialState());
  useOverlayStore.setState(useOverlayStore.getInitialState());
  useSideQuestionsStore.setState(useSideQuestionsStore.getInitialState());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "isTauri");
});

describe("Side questions (ADR 0075)", () => {
  it("/btw is listed with what it does", async () => {
    const { user, box } = await open();

    await user.type(box, "/bt");

    expect(await screen.findByRole("option", { name: /^\/btw/ })).toHaveTextContent(
      "Ask a side question that stays out of the conversation",
    );
  });

  it("/btw asks Claude, streams the answer in an overlay, and sends no message", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/btw Which word did I give you?{Enter}");
    const overlay = await screen.findByRole("dialog", { name: "Side question" });
    expect(overlay).toHaveTextContent("Which word did I give you?");
    expect(rust.callsTo("ask_side_question")).toMatchObject([
      { sessionId: "session-1", question: "Which word did I give you?", earlier: [] },
    ]);

    rust.emitSide({ type: "text", text: "It was **PINE" });
    rust.emitSide({ type: "text", text: "APPLE**." });
    rust.emitSide({ type: "finished" });

    await waitFor(() => {
      expect(
        within(overlay).getByText("PINEAPPLE", { selector: '[data-streamdown="strong"]' }),
      ).toBeVisible();
    });
    expect(rust.sent()).toHaveLength(0);
    expect(box).toHaveValue("");
    expect(screen.getByRole("feed", { name: "Messages" }).querySelectorAll("article")).toHaveLength(
      1,
    );
  });

  it("Esc closes the overlay, and stops an answer still coming, not the reply", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/btw Which word?{Enter}");
    await screen.findByRole("dialog", { name: "Side question" });
    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Side question" })).not.toBeInTheDocument();
    });
    expect(rust.callsTo("stop_side_question")).toEqual([{ sessionId: "session-1", number: 1 }]);
    expect(rust.stops()).toHaveLength(0);
  });

  it("Esc before Rust took the side question still stops it, once Rust says its number", async () => {
    const { rust, user, box } = await open({ holding: ["ask_side_question"] });

    await user.type(box, "/btw Which word?{Enter}");
    await screen.findByRole("dialog", { name: "Side question" });
    await user.keyboard("{Escape}");
    expect(rust.callsTo("stop_side_question")).toEqual([]);
    rust.release("ask_side_question");

    await waitFor(() => {
      expect(rust.callsTo("stop_side_question")).toEqual([{ sessionId: "session-1", number: 1 }]);
    });
  });

  it("leaves the focus in the message box, and Shift+Tab goes from there into the overlay", async () => {
    const { rust, user, box } = await open();
    await user.type(box, "/btw Which word?{Enter}");
    rust.emitSide({ type: "text", text: "PINEAPPLE." });
    rust.emitSide({ type: "finished" });
    const overlay = await screen.findByRole("dialog", { name: "Side question" });
    expect(box).toHaveFocus();

    await user.keyboard("{Shift>}{Tab}{/Shift}");

    expect(within(overlay).getByRole("button", { name: "Copy" })).toHaveFocus();
  });

  it("closing the overlay from inside it gives the focus back to the message box", async () => {
    const { rust, user, box } = await open();
    await user.type(box, "/btw Which word?{Enter}");
    rust.emitSide({ type: "text", text: "PINEAPPLE." });
    rust.emitSide({ type: "finished" });
    const overlay = await screen.findByRole("dialog", { name: "Side question" });

    within(overlay).getByRole("button", { name: "Copy" }).focus();
    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(box).toHaveFocus();
    });
  });

  it("a later side question carries the earlier ones, which Previous and Next show", async () => {
    const { rust, user, box } = await open();
    await user.type(box, "/btw Which word?{Enter}");
    rust.emitSide({ type: "text", text: "PINEAPPLE." });
    rust.emitSide({ type: "finished" });

    await user.type(box, "/btw How many letters?{Enter}");
    rust.emitSide({ type: "text", text: "Nine." });
    rust.emitSide({ type: "finished" });

    expect(rust.callsTo("ask_side_question")[1]).toMatchObject({
      question: "How many letters?",
      earlier: [{ question: "Which word?", answer: "PINEAPPLE." }],
    });
    const overlay = await screen.findByRole("dialog", { name: "Side question" });
    expect(await within(overlay).findByText("Nine.")).toBeVisible();
    expect(overlay).toHaveTextContent("2 of 2");

    await user.click(within(overlay).getByRole("button", { name: "Earlier side question" }));
    expect(overlay).toHaveTextContent("Which word?");
    expect(await within(overlay).findByText("PINEAPPLE.")).toBeVisible();
    await user.click(within(overlay).getByRole("button", { name: "Later side question" }));
    expect(await within(overlay).findByText("Nine.")).toBeVisible();

    await user.click(within(overlay).getByRole("button", { name: "Clear earlier" }));
    await user.type(box, "/btw And backwards?{Enter}");
    expect(rust.callsTo("ask_side_question")[2]).toMatchObject({
      earlier: [{ question: "How many letters?", answer: "Nine." }],
    });
  });

  it("Clear earlier keeps the side question shown and every newer one, the one still answered too", async () => {
    const { rust, user, box } = await open();
    await askAndAnswer({ rust, user, box }, [
      ["First?", "One."],
      ["Second?", "Two."],
      ["Third?", "Three."],
    ]);
    await user.type(box, "/btw Fourth?{Enter}");
    const overlay = await screen.findByRole("dialog", { name: "Side question" });
    const earlier = within(overlay).getByRole("button", { name: "Earlier side question" });
    await user.click(earlier);
    await user.click(earlier);
    expect(overlay).toHaveTextContent("Second?");

    await user.click(within(overlay).getByRole("button", { name: "Clear earlier" }));

    expect(overlay).toHaveTextContent("Second?");
    expect(overlay).toHaveTextContent("1 of 3");
    expect(overlay.contains(document.activeElement)).toBe(true);
    expect(rust.callsTo("stop_side_question")).toEqual([]);
    rust.emitSide({ type: "text", text: "Four." });
    rust.emitSide({ type: "finished" });
    const later = within(overlay).getByRole("button", { name: "Later side question" });
    await user.click(later);
    await user.click(later);
    expect(await within(overlay).findByText("Four.")).toBeVisible();
  });

  it("a side question carries only the newest 20 answered ones", async () => {
    const { rust, user, box } = await open();
    await askAndAnswer(
      { rust, user, box },
      Array.from({ length: 21 }, (_, at) => [`Q${at + 1}?`, `A${at + 1}.`] as const),
    );

    await user.type(box, "/btw Last?{Enter}");

    const { earlier } = z
      .object({ earlier: z.array(z.object({ question: z.string() })) })
      .parse(rust.callsTo("ask_side_question").at(-1));
    expect(earlier.map(({ question }) => question)).toEqual(
      Array.from({ length: 20 }, (_, at) => `Q${at + 2}?`),
    );
  });

  it("a refusal that comes late leaves the side question the person went back to on screen", async () => {
    const { rust, user, box } = await open();
    await askAndAnswer({ rust, user, box }, [
      ["First?", "One."],
      ["Second?", "Two."],
    ]);
    rust.hold("ask_side_question");
    await user.type(box, "/btw Third?{Enter}");
    const overlay = await screen.findByRole("dialog", { name: "Side question" });
    const earlier = within(overlay).getByRole("button", { name: "Earlier side question" });
    await user.click(earlier);
    await user.click(earlier);
    expect(overlay).toHaveTextContent("First?");

    rust.release("ask_side_question", "ARD-AGT-001");

    await screen.findByText(/ARD-AGT-001|could not|not found/i);
    expect(overlay).toHaveTextContent("First?");
    expect(overlay).toHaveTextContent("1 of 2");
  });

  it("an answer that ends with no text says Claude gave none, and says it aloud", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/btw Which word?{Enter}");
    rust.emitSide({ type: "finished" });

    const overlay = await screen.findByRole("dialog", { name: "Side question" });
    expect(
      await within(overlay).findByText("Claude gave no answer.", {
        selector: "p:not([aria-live])",
      }),
    ).toBeVisible();
    expect(within(overlay).queryByText("Claude is answering…")).not.toBeInTheDocument();
    expect(overlay.querySelector('[aria-live="polite"]')).toHaveTextContent(
      "Claude gave no answer.",
    );
  });

  it("deleting the session forgets its side questions, and an answer coming late adds none", async () => {
    const { rust, user, box } = await open();
    await user.type(box, "/btw Which word?{Enter}");
    rust.emitSide({ type: "text", text: "PINE" });

    within(screen.getByRole("complementary", { name: "Sidebar" }))
      .getByRole("link", { name: "Remember a word" })
      .focus();
    await user.keyboard("{Delete}");
    await user.click(await screen.findByRole("button", { name: "Delete session" }));
    await waitFor(() => {
      expect(rust.callsTo("delete_session")).toHaveLength(1);
    });
    rust.emitSide({ type: "text", text: "APPLE." });

    await waitFor(() => {
      expect(useSideQuestionsStore.getState().sessions).toEqual({});
    });
  });

  it("a side question can be asked while a reply runs, and Esc then closes it, not the reply", async () => {
    const { rust, user, box } = await open();
    await user.type(box, "Write the tests{Enter}");
    await screen.findByRole("button", { name: /^Stop/ });

    await user.type(box, "/btw Which word?{Enter}");

    expect(await screen.findByRole("dialog", { name: "Side question" })).toBeVisible();
    expect(rust.callsTo("ask_side_question")).toHaveLength(1);
    expect(rust.sent()).toHaveLength(1);
    expect(box).toHaveValue("");

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Side question" })).not.toBeInTheDocument();
    });
    expect(rust.stops()).toHaveLength(0);
  });

  it("/btw alone opens the latest answer again, or says there is none", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/btw{Enter}");
    expect(
      await screen.findByText("No side question yet. Type /btw and a question."),
    ).toBeInTheDocument();

    await user.type(box, "/btw Which word?{Enter}");
    rust.emitSide({ type: "text", text: "PINEAPPLE." });
    rust.emitSide({ type: "finished" });
    await user.keyboard("{Escape}");
    await user.type(box, "/btw{Enter}");

    const overlay = await screen.findByRole("dialog", { name: "Side question" });
    expect(await within(overlay).findByText("PINEAPPLE.")).toBeVisible();
    expect(rust.callsTo("ask_side_question")).toHaveLength(1);
  });

  it("a session Claude has not answered yet says so, and keeps the question in the box", async () => {
    const { rust, user, box } = await open({
      sessions: [{ ...claudeSession(), turns: [] }],
    });

    await user.type(box, "/btw Which word?{Enter}");

    expect(
      await screen.findByText("Ask a side question once Claude has answered a message."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Side question" })).not.toBeInTheDocument();
    expect(box).toHaveValue("/btw Which word?");
    expect(rust.sent()).toHaveLength(0);
  });

  it("an answer that fails says why, as a reply would", async () => {
    const { rust, user, box } = await open();

    await user.type(box, "/btw Which word?{Enter}");
    rust.emitSide({ type: "failed", message: "Not logged in", code: "ARD-AGT-012" });

    const overlay = await screen.findByRole("dialog", { name: "Side question" });
    expect(await within(overlay).findByText("ARD-AGT-012")).toBeVisible();
  });

  it("the overlay has no accessibility violations", async () => {
    const { rust, user, box } = await open();
    await user.type(box, "/btw Which word?{Enter}");
    rust.emitSide({ type: "text", text: "PINEAPPLE." });
    rust.emitSide({ type: "finished" });
    await user.type(box, "/btw And backwards?{Enter}");
    rust.emitSide({ type: "text", text: "ELPPAENIP." });
    rust.emitSide({ type: "finished" });
    await screen.findByText("ELPPAENIP.");

    await expectNoAccessibilityViolations(document.body);
  });
});
