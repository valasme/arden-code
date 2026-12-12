import type { Item, Session, Turn, TurnEvent } from "@/ipc/bindings";

/** Whether the session has the turn an event is about. */
export function hasTurn(session: Session, event: TurnEvent): boolean {
  return session.turns.some((turn) => turn.id === event.turnId);
}

function withDelta(item: Item, itemId: string, text: string): Item {
  if (item.id !== itemId) return item;
  return item.type === "text" || item.type === "thinking"
    ? { ...item, text: item.text + text }
    : item;
}

/**
 * What was still under way in a turn that is over, settled, as Rust's turn settles it: a tool that
 * was running stopped with it, and an approval request, questions or a plan that still waited need
 * no answer any more.
 */
function settled(items: readonly Item[]): Item[] {
  return items.map((item) => {
    if (item.type === "toolCall" && item.status === "running")
      return { ...item, status: "stopped" };
    if (item.type === "approval" && item.state === "waiting")
      return { ...item, state: "cancelled" };
    if (item.type === "questions" && item.state === "waiting")
      return { ...item, state: "cancelled" };
    if (item.type === "plan" && item.state === "waiting") return { ...item, state: "cancelled" };
    return item;
  });
}

/** The turn after the person stopped its reply: what was under way is settled, and a marker says so. */
function stopped(turn: Turn): Turn {
  const marker = `${turn.id}-stopped`;
  const items = settled(turn.items);
  if (!items.some((item) => item.id === marker)) {
    items.push({ type: "status", id: marker, kind: "stopped" });
  }
  return { ...turn, status: "stopped", items };
}

function applyToTurn(turn: Turn, event: TurnEvent): Turn {
  switch (event.type) {
    case "itemAdded": {
      const known = turn.items.some((item) => item.id === event.item.id);
      return {
        ...turn,
        items: known
          ? turn.items.map((item) => (item.id === event.item.id ? event.item : item))
          : [...turn.items, event.item],
      };
    }
    case "textDelta": {
      const known = turn.items.some((item) => item.id === event.itemId);
      return {
        ...turn,
        items: known
          ? turn.items.map((item) => withDelta(item, event.itemId, event.text))
          : [...turn.items, { type: "text", id: event.itemId, text: event.text }],
      };
    }
    case "toolCallEnded":
      return {
        ...turn,
        items: turn.items.map((item) =>
          item.type === "toolCall" && item.id === event.itemId
            ? { ...item, status: event.status, output: event.output }
            : item,
        ),
      };
    case "stopped":
      return stopped(turn);
    // The agent gave what a rewind needs (ADR 0071). A turn it started by itself has no message to
    // go back before (ADR 0077).
    case "rewindable":
      return turn.origin.kind === "message" ? { ...turn, canRewind: true } : turn;
    // About the session, not the turn.
    case "contextWindowChanged":
      return turn;
    case "finished":
    case "failed":
      break;
  }
  // A reply that ended, finished or failed, settles what was under way, as a stopped one does (#292).
  return {
    ...turn,
    status: event.type === "finished" ? "done" : "failed",
    items: settled(turn.items),
  };
}

/** The session after one event of a reply. Events about turns it does not have change nothing. */
export function applyTurnEvent(session: Session, event: TurnEvent): Session {
  // What the agent reported about the session itself, once the reply ended (ADR 0044).
  if (event.type === "contextWindowChanged") {
    return { ...session, contextWindow: event.contextWindow };
  }
  return {
    ...session,
    turns: session.turns.map((turn) =>
      turn.id === event.turnId ? applyToTurn(turn, event) : turn,
    ),
  };
}
