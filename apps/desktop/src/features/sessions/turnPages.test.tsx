import { QueryClient } from "@tanstack/react-query";
import { mockIPC } from "@tauri-apps/api/mocks";
import { z } from "zod";

import { type Session, TURN_PAGE, type Turn } from "@/ipc/bindings";
import { sessionQuery } from "@/ipc/queries";

import { readEveryTurn } from "./turnPages";

const turn = (number: number): Turn => ({
  id: `turn-${number}`,
  prompt: `Message number ${number}`,
  origin: { kind: "message" },
  startedAt: "2026-09-30T14:05:10Z",
  status: "done",
  canRewind: false,
  items: [],
});

/** Rust with a session of `count` turns that it sends by page (ADR 0101); records the reads. */
function pagedRust(count: number) {
  const turns = Array.from({ length: count }, (_, index) => turn(index + 1));
  const session: Session = {
    id: "session-1",
    projectId: "playground",
    agent: "demo",
    title: null,
    createdAt: "2026-09-30T14:05:09Z",
    updatedAt: "2026-09-30T14:05:10Z",
    pinned: false,
    archivedAt: null,
    linkedFrom: null,
    turns,
  };
  const asked: string[] = [];
  mockIPC((command, payload) => {
    if (command === "get_session") {
      const { turns: latest } = z.object({ turns: z.number() }).parse(payload);
      asked.push(`get_session ${latest}`);
      const from = Math.max(0, turns.length - Math.max(latest, TURN_PAGE));
      return { ...session, turns: turns.slice(from), earlierTurns: from };
    }
    if (command === "earlier_turns") {
      const { before } = z.object({ before: z.string() }).parse(payload);
      asked.push(`earlier_turns ${before}`);
      const end = turns.findIndex((each) => each.id === before);
      const from = Math.max(0, end - TURN_PAGE);
      return { turns: turns.slice(from, end), earlier: from };
    }
    return null;
  });
  return asked;
}

describe("A long session's pages (ADR 0101)", () => {
  it("reads every turn page by page for what needs them all, in order", async () => {
    const asked = pagedRust(120);
    const client = new QueryClient();
    await client.fetchQuery(sessionQuery("session-1"));

    const session = await readEveryTurn(client, "session-1");

    expect(session?.turns.map((each) => each.id)).toEqual(
      Array.from({ length: 120 }, (_, index) => `turn-${index + 1}`),
    );
    expect(session?.earlierTurns).toBe(0);
    expect(asked).toEqual([
      `get_session ${TURN_PAGE}`,
      "earlier_turns turn-71",
      "earlier_turns turn-21",
    ]);
  });

  it("keeps as many turns as the page has when the session is read again", async () => {
    const asked = pagedRust(120);
    const client = new QueryClient();
    await client.fetchQuery(sessionQuery("session-1"));
    await readEveryTurn(client, "session-1");

    await client.refetchQueries({ queryKey: sessionQuery("session-1").queryKey });

    expect(asked.at(-1)).toBe("get_session 120");
    expect(client.getQueryData(sessionQuery("session-1").queryKey)?.turns).toHaveLength(120);
  });
});
