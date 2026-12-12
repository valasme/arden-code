import type { Item, Session, Turn, TurnEvent } from "@/ipc/bindings";

/**
 * Where the turn an event is about is in the session, or -1. A reply streams into the last turn,
 * or one near it, so it is looked for from the end: a long session is not gone through for each
 * piece of a reply (#334).
 */
function turnAt(session: Session, turnId: string): number {
  return session.turns.findLastIndex((turn) => turn.id === turnId);
}

/** Whether the session has the turn an event is about. */
export function hasTurn(session: Session, event: TurnEvent): boolean {
  return turnAt(session, event.turnId) !== -1;
}

/** Where an item is in a turn, or -1, looked for from the end, where a reply adds to it. */
function itemAt(turn: Turn, itemId: string): number {
  return turn.items.findLastIndex((item) => item.id === itemId);
}

function withDelta(item: Item, text: string): Item {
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
      const at = itemAt(turn, event.item.id);
      return {
        ...turn,
        items: at === -1 ? [...turn.items, event.item] : turn.items.with(at, event.item),
      };
    }
    case "textDelta": {
      const at = itemAt(turn, event.itemId);
      return {
        ...turn,
        items:
          at === -1
            ? [...turn.items, { type: "text", id: event.itemId, text: event.text }]
            : turn.items.with(at, withDelta(turn.items[at]!, event.text)),
      };
    }
    case "toolCallEnded": {
      const at = itemAt(turn, event.itemId);
      const item = turn.items[at];
      if (item?.type !== "toolCall") return turn;
      return {
        ...turn,
        items: turn.items.with(at, { ...item, status: event.status, output: event.output }),
      };
    }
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
  const at = turnAt(session, event.turnId);
  if (at === -1) return session;
  return { ...session, turns: session.turns.with(at, applyToTurn(session.turns[at]!, event)) };
}

/**
 * The session with a turn its agent started by itself (ADR 0077), last, and when it was last used,
 * which is then: Rust tells only the turn (#334). A session that has it already is as it is.
 */
export function withTurnStarted(session: Session, turn: Turn, updatedAt: string): Session {
  if (turnAt(session, turn.id) !== -1) return session;
  return { ...session, updatedAt, turns: [...session.turns, turn] };
}
