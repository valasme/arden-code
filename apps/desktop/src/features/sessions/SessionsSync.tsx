import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffectEvent, useRef } from "react";

import { commands, events, type SessionOpen, type TurnEvent } from "@/ipc/bindings";
import {
  agentsQuery,
  backgroundWorkQuery,
  newSessionKey,
  sessionListQuery,
  sessionQuery,
} from "@/ipc/queries";
import { showNoticeToast } from "@/lib/errorToasts";
import { useTakeOnce } from "@/lib/useTakeOnce";
import { useTauriListener } from "@/lib/useTauriListener";

import { applyTurnEvent, hasTurn, withTurnStarted } from "./turnEvents";

/**
 * Keeps the page in step with what Rust did with the sessions on its own. It shows the session Rust
 * made for a folder that was opened, for example by the `arden-code` terminal command: the one that
 * was waiting when the page came up, and any that come later. It also shows the notice for a
 * sessions file that could not be used, or a reply that could not be saved in it (ADR 0035), the
 * name an agent gives a session (ADR 0050), and a turn Claude Code starts by itself and the
 * background work it runs (ADR 0077).
 * Draws nothing.
 */
export function SessionsSync() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const router = useRouter();
  const folderRequested = useRef(false);

  const show = useEffectEvent(({ id, origin }: SessionOpen) => {
    // Refreshing for the folder can finish a previous invalidation before we navigate.
    if (origin === "folder") folderRequested.current = true;
    const canShow = () =>
      origin === "folder" ||
      (!folderRequested.current && router.options.context.canRestoreSession());
    if (!canShow()) return;
    queryClient
      .invalidateQueries({ queryKey: sessionListQuery.queryKey })
      .then(() => {
        return canShow() ? navigate({ to: "/session/$id", params: { id } }) : undefined;
      })
      .catch(() => {});
  });

  // The session waiting for the page, such as the one open last time or one made for a folder that
  // was opened, is only ever taken: the event says one is waiting, and the page takes it then, and
  // once more as soon as it listens, for one that started waiting before. Whichever asks first gets
  // it, so it is shown once, and never again on a later start of the page.
  const showWaiting = useEffectEvent(() => {
    commands
      .takePendingOpen()
      .then((request) => {
        if (request !== null) show(request);
      })
      .catch(() => {});
  });
  useTauriListener(
    async () => {
      const stopListening = await events.sessionRequested.listen(() => {
        folderRequested.current = true;
        showWaiting();
      });
      showWaiting();
      return stopListening;
    },
    { critical: true },
  );

  // What Rust found about the agent programs after it started can change the agent of a new
  // session (ADR 0039).
  useTauriListener(() =>
    events.agentsDetected.listen(({ payload }) => {
      queryClient.setQueryData(agentsQuery.queryKey, payload.detections);
      queryClient.invalidateQueries({ queryKey: newSessionKey }).catch(() => {});
    }),
  );

  // A session's permission mode changed outside the page: Claude entered Plan by itself, or Claude
  // Code refused the mode chosen and kept its own, which the notice explains (ADR 0044).
  useTauriListener(() =>
    events.sessionChanged.listen(({ payload }) => {
      queryClient.setQueryData(sessionQuery(payload.sessionId).queryKey, (session) =>
        session ? { ...session, permissionMode: payload.permissionMode } : session,
      );
      queryClient.invalidateQueries({ queryKey: newSessionKey }).catch(() => {});
      if (payload.notice) showNoticeToast(payload.notice);
    }),
  );

  // A session's agent named it from its first message (ADR 0050): the header and the lists take
  // the name.
  useTauriListener(() =>
    events.sessionNamed.listen(({ payload }) => {
      queryClient.setQueryData(sessionQuery(payload.sessionId).queryKey, (session) =>
        session ? { ...session, title: payload.title } : session,
      );
      queryClient.invalidateQueries({ queryKey: sessionListQuery.queryKey }).catch(() => {});
    }),
  );

  // Claude Code started a turn by itself, as background work finished (ADR 0077). Rust gives the
  // turn, which the session now ends with, and the turn's events follow; a read of the session
  // still on its way is older, so it is dropped first, and the events that come meanwhile wait. A
  // session the page has not read yet is read now, with the turn.
  const waitingEvents = useRef(new Map<string, TurnEvent[]>());
  const applyToSession = (sessionId: string, event: TurnEvent) => {
    queryClient.setQueryData(sessionQuery(sessionId).queryKey, (session) =>
      session && hasTurn(session, event) ? applyTurnEvent(session, event) : session,
    );
  };
  useTauriListener(() =>
    events.turnStartedByItself.listen(({ payload }) => {
      const key = sessionQuery(payload.sessionId).queryKey;
      waitingEvents.current.set(payload.sessionId, []);
      queryClient
        .cancelQueries({ queryKey: key, exact: true })
        .then(async () => {
          if (queryClient.getQueryData(key) === undefined) {
            // The sidebar shows the reply running from the session the page keeps. One that
            // cannot be read now is read when it is opened.
            await queryClient.fetchQuery(sessionQuery(payload.sessionId)).catch(() => {});
          } else {
            queryClient.setQueryData(key, (session) =>
              session ? withTurnStarted(session, payload.turn, payload.updatedAt) : session,
            );
          }
          const waited = waitingEvents.current.get(payload.sessionId) ?? [];
          waitingEvents.current.delete(payload.sessionId);
          for (const event of waited) applyToSession(payload.sessionId, event);
          return queryClient.invalidateQueries({ queryKey: sessionListQuery.queryKey });
        })
        .catch(() => {});
    }),
  );
  useTauriListener(() =>
    events.turnChangedByItself.listen(({ payload }) => {
      const waiting = waitingEvents.current.get(payload.sessionId);
      if (waiting) waiting.push(payload.event);
      else applyToSession(payload.sessionId, payload.event);
    }),
  );

  // What a session's agent runs in the background changed (ADR 0077).
  useTauriListener(() =>
    events.backgroundWorkChanged.listen(({ payload }) => {
      queryClient.setQueryData(backgroundWorkQuery(payload.sessionId).queryKey, payload.work);
    }),
  );

  // A reply that could not be written to the sessions file is still shown, until the app closes.
  useTauriListener(() =>
    events.replyNotSaved.listen(({ payload }) => {
      showNoticeToast(payload.notice);
    }),
  );

  // A problem with the sessions file found while starting waited for the page.
  useTakeOnce(commands.takeSessionsNotice, (notice) => {
    if (notice) showNoticeToast(notice);
  });

  return null;
}
