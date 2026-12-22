import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useCallback } from "react";

import { commands, type NewSession } from "@/ipc/bindings";
import { sessionListQuery, sessionQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";
import { useDraftsStore } from "@/state/drafts";

/**
 * Starts a session in a project, the Playground when none is given, and opens it: as `start` says,
 * in one call, or as a new session there starts (ADR 0039, 0041 and 0044). `sendFirst` then sends
 * it its first message, and until that is there the session asks for none. Answers its id, or
 * nothing when it could not be started, which the person is told about with the error's code.
 */
export function useStartSession() {
  const router = useRouter();
  const queryClient = useQueryClient();

  return useCallback(
    async (
      projectId?: string,
      start?: NewSession,
      sendFirst?: (sessionId: string) => Promise<void>,
    ): Promise<string | undefined> => {
      const { startFromWelcome, setFirstMessageFor } = useDraftsStore.getState();
      try {
        const session = await commands.createSession(projectId ?? null, start ?? null);
        // It opens as it was made, with nothing to read first.
        queryClient.setQueryData(sessionQuery(session.id).queryKey, session);
        await queryClient.invalidateQueries({ queryKey: sessionListQuery.queryKey });
        if (router.state.location.pathname === "/") startFromWelcome(session.id);
        if (sendFirst) setFirstMessageFor(session.id);
        await router.navigate({ to: "/session/$id", params: { id: session.id } });
        await sendFirst?.(session.id);
        return session.id;
      } catch (error) {
        showErrorToast(toAppError(error));
        return undefined;
      } finally {
        if (sendFirst) setFirstMessageFor(null);
      }
    },
    [router, queryClient],
  );
}
