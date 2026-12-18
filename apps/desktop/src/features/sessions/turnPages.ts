import type { QueryClient } from "@tanstack/react-query";

import { commands, type Session } from "@/ipc/bindings";
import { sessionQuery } from "@/ipc/queries";

/** The reads of earlier turns under way, by session, so a session reads each page once. */
const reading = new Map<string, Promise<boolean>>();

/**
 * Reads the page of turns that came before the ones the page has, and puts them before them
 * (ADR 0101), calling `beforeInsert` just before. Answers whether there were any. A read already
 * under way is waited for instead.
 */
export function readEarlierTurns(
  client: QueryClient,
  sessionId: string,
  beforeInsert?: () => void,
): Promise<boolean> {
  const under = reading.get(sessionId);
  if (under) return under;
  const { queryKey } = sessionQuery(sessionId);
  const held = client.getQueryData(queryKey);
  const first = held?.turns[0];
  if (!held || !first || (held.earlierTurns ?? 0) === 0) return Promise.resolve(false);
  const read = commands
    .earlierTurns(sessionId, first.id)
    .then((page) => {
      beforeInsert?.();
      client.setQueryData(queryKey, (now: Session | undefined) =>
        // A session read again meanwhile, or rewound, starts from what it has now.
        now?.turns[0]?.id === first.id
          ? { ...now, turns: [...page.turns, ...now.turns], earlierTurns: page.earlier }
          : now,
      );
      return page.turns.length > 0;
    })
    .finally(() => {
      reading.delete(sessionId);
    });
  reading.set(sessionId, read);
  return read;
}

/**
 * Reads every turn of a session the page does not have yet, for what needs them all, such as
 * Rewind and copying the transcript (ADR 0101). Answers the session as it then is.
 */
export async function readEveryTurn(
  client: QueryClient,
  sessionId: string,
): Promise<Session | undefined> {
  // One page after another: each read starts from the turn the last one put first.
  // oxlint-disable-next-line no-await-in-loop
  while (await readEarlierTurns(client, sessionId));
  return client.getQueryData(sessionQuery(sessionId).queryKey);
}
