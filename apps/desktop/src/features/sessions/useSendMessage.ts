import { useQueryClient } from "@tanstack/react-query";
import { Channel } from "@tauri-apps/api/core";
import { useCallback } from "react";

import { commands, type Session, type TurnEvent } from "@/ipc/bindings";
import { sessionListQuery, sessionQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";

import { applyTurnEvent, hasTurn } from "./turnEvents";

/**
 * Sends a message to a session and shows the reply as it streams in. Rust answers with the
 * session as it is when the reply starts, and then sends the reply through a channel; events that
 * arrive before that answer wait for it, and a read of the session still on its way is dropped.
 * With an `instruction`, the agent is told that in place of the message, which the session shows
 * as typed, as for `/subtask` (ADR 0077). Answers whether Rust took the message; when it did not,
 * the person is told why.
 */
export function useSendMessage() {
  const queryClient = useQueryClient();

  return useCallback(
    async (sessionId: string, text: string, instruction?: string): Promise<boolean> => {
      const key = sessionQuery(sessionId).queryKey;
      const waiting: TurnEvent[] = [];
      const apply = (event: TurnEvent) => {
        queryClient.setQueryData(key, (session) =>
          session && hasTurn(session, event) ? applyTurnEvent(session, event) : session,
        );
      };

      const channel = new Channel<TurnEvent>((event) => {
        const session = queryClient.getQueryData(key);
        if (session && hasTurn(session, event)) {
          apply(event);
        } else {
          waiting.push(event);
        }
      });

      let session: Session;
      try {
        session = await commands.sendMessage(sessionId, text, instruction ?? null, channel);
      } catch (error) {
        showErrorToast(toAppError(error));
        return false;
      }
      try {
        // A read of the session still on its way, such as the first one of a session just opened,
        // is older than this answer: landing after it, it would put the session back as it was
        // before the message, and the reply would have no turn to stream into.
        await queryClient.cancelQueries({ queryKey: key, exact: true });
        queryClient.setQueryData(key, session);
        for (const event of waiting.splice(0)) apply(event);
        await queryClient.invalidateQueries({ queryKey: sessionListQuery.queryKey });
      } catch (error) {
        // The message was sent: only showing it went wrong.
        showErrorToast(toAppError(error));
      }
      return true;
    },
    [queryClient],
  );
}
