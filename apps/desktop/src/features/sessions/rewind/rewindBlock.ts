import type { Session, Turn } from "@/ipc/bindings";

import { waitingRequest } from "../waiting";

/** Why no message of a session can be rewound to now (ADR 0071). */
export type SessionBlock = "archived" | "waiting" | "replying";

/** Why a message cannot be rewound to: its session's reason, or that it has no ids. */
export type RewindBlock = SessionBlock | "noIds";

/**
 * Why no message of the session can be rewound to now, if anything stops it: an archived session,
 * Claude waiting for an answer, or a reply running (ADR 0071).
 */
export function sessionBlock(session: Pick<Session, "archivedAt" | "turns">): SessionBlock | null {
  if (session.archivedAt !== null) return "archived";
  if (waitingRequest(session.turns.at(-1)) !== undefined) return "waiting";
  if (session.turns.some((turn) => turn.status === "running")) return "replying";
  return null;
}

/**
 * Why `turn` cannot be rewound to, given its session's reason: that one first, then a turn sent
 * before Arden Code kept what a rewind needs.
 */
export function rewindBlock(blocked: SessionBlock | null, turn: Turn): RewindBlock | null {
  return blocked ?? (turn.canRewind === true ? null : "noIds");
}

/** The first line of a message, as a list or a dialog names it. */
export function firstLine(text: string): string {
  return text.trim().split(/\r?\n/, 1)[0] ?? "";
}
