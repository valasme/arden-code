import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useEffectEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { sessionQuery } from "@/ipc/queries";

import { waitingRequest } from "./waiting";

/** The notice of one session's waiting request: one at a time for each session. */
const noticeId = (sessionId: string) => `waiting-${sessionId}`;

/**
 * Tells the person when an agent starts waiting for their answer in a session that is not on
 * screen, while Arden Code's window is in front (ADR 0095): a notice that names the session, with
 * Show, which opens it. A window not in front gets the desktop notification instead, and the
 * session on screen has its card. It watches every session the page holds, whether its reply was
 * sent from here or its agent started the turn by itself.
 */
export function WaitingNotices() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const { id: shown } = useParams({ strict: false });

  // The session opened, by Show or otherwise, needs no notice any more.
  useEffect(() => {
    if (shown !== undefined) toast.dismiss(noticeId(shown));
  }, [shown]);

  const started = useEffectEvent((sessionId: string) => {
    if (sessionId === shown || !document.hasFocus()) return;
    const session = queryClient.getQueryData(sessionQuery(sessionId).queryKey);
    if (!session) return;
    toast.info(
      t("sessions.waitingElsewhere.notice", {
        agent: t(`agents.${session.agent}.name`),
        title: session.title ?? t("sessions.untitled"),
      }),
      {
        id: noticeId(sessionId),
        action: {
          label: t("sessions.waitingElsewhere.show"),
          onClick: () => {
            void navigate({ to: "/session/$id", params: { id: sessionId } });
          },
        },
      },
    );
  });

  useEffect(() => {
    // By session: the id of the request that waits, or null while none does. A session first seen
    // already waiting is not news.
    const waiting = new Map<string, string | null>();
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success") return;
      const [kind, sessionId] = event.query.queryKey;
      if (kind !== "session" || typeof sessionId !== "string") return;
      const session = queryClient.getQueryData(sessionQuery(sessionId).queryKey);
      const now = waitingRequest(session?.turns.at(-1))?.id ?? null;
      const before = waiting.get(sessionId);
      waiting.set(sessionId, now);
      if (now !== null && before !== undefined && now !== before) started(sessionId);
    });
  }, [queryClient]);

  return null;
}
