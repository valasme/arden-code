import { useQuery } from "@tanstack/react-query";

import type { Turn } from "@/ipc/bindings";
import { sessionQuery } from "@/ipc/queries";

import { waitingRequest } from "./waiting";

/** Whether a reply runs in a session, or waits for the person's answer, or neither. */
export type ReplyState = "replying" | "waiting" | null;

/** What a session's last turn says of its reply. */
export function replyStateOf(last: Turn | undefined): ReplyState {
  if (last?.status !== "running") return null;
  return waitingRequest(last) ? "waiting" : "replying";
}

/**
 * What the page knows of a session's reply. A reply is started from the page, or by the agent by
 * itself, which Rust tells the page, and the page then reads a session it has not read yet (ADR
 * 0077); the page keeps the session as it streams, so a session it has not loaded has none
 * running. Never fetched here.
 */
export function useReplyState(sessionId: string): ReplyState {
  // Only the state is read, so a row is drawn again when it changes, not for each piece of a reply
  // that streams (F-220).
  const { data = null } = useQuery({
    ...sessionQuery(sessionId),
    enabled: false,
    select: (session) => replyStateOf(session.turns.at(-1)),
  });
  return data;
}
