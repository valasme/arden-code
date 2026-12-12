import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { commands, type SessionSummary } from "@/ipc/bindings";
import { noSessions, sessionListQuery } from "@/ipc/queries";
import { showErrorToast } from "@/lib/errorToasts";
import { toAppError } from "@/lib/errors";

import { useDraftsStore } from "@/state/drafts";

import { copyName } from "./sessionName";
import { findSession } from "./sessionList";
import { useSendMessage } from "./useSendMessage";

/** How a session is copied (ADR 0076). */
export interface CopyOptions {
  /** The copy's name; empty or none names it "… (copy)" after the original. */
  name?: string;
  /**
   * A message to send in the copy at once; empty or none sends nothing. When it is not sent, it
   * waits in the copy's message box.
   */
  prompt?: string;
  /** Whether to open the copy, as /branch does, or stay, as /fork does. */
  open: boolean;
}

/** Says that a session Claude has not answered yet has nothing to copy (ADR 0076). */
export function sayNothingToCopy(t: TFunction) {
  toast.info(`${t("errors.ARD-AGT-034.what")} ${t("errors.ARD-AGT-034.action")}`);
}

/**
 * Copies a Claude session into a linked session with its turns so far (ADR 0076). The copy opens,
 * or a notice offers to open it. Answers whether it was copied; why not is said in a notice. A
 * message that was to be sent in the copy and was not is not lost: it waits in the copy's message
 * box, and the notice says so.
 */
export function useCopySession(): (sessionId: string, options: CopyOptions) => Promise<boolean> {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const send = useSendMessage();

  return useCallback(
    async (sessionId, { name = "", prompt = "", open }) => {
      // The name is said here, in the person's language; with no title there is none to say.
      const list = queryClient.getQueryData(sessionListQuery.queryKey) ?? noSessions;
      const title = findSession(list, sessionId)?.title ?? null;
      const named = name !== "" ? name : title === null ? null : copyName(t, title);
      let copy: SessionSummary;
      try {
        copy = await commands.copySession(sessionId, named);
      } catch (error) {
        const appError = toAppError(error);
        // Before Claude has answered there is nothing to copy: said plainly, as /btw says it.
        if (appError.code === "ARD-AGT-034") {
          sayNothingToCopy(t);
        } else {
          showErrorToast(appError);
        }
        return false;
      }
      await queryClient.invalidateQueries({ queryKey: sessionListQuery.queryKey });
      const openCopy = () => navigate({ to: "/session/$id", params: { id: copy.id } });
      if (open) await openCopy();
      const sent = prompt === "" || (await send(copy.id, prompt));
      // Why it was not sent is said already; the message waits in the copy, to send again.
      if (!sent) useDraftsStore.getState().giveBack(copy.id, prompt);
      if (!open) {
        const said = { title: copy.title ?? "" };
        const action = {
          label: t("sessions.copy.open"),
          onClick: () => {
            void openCopy();
          },
        };
        if (sent) toast.success(t("sessions.copy.made", said), { action });
        else toast.info(t("sessions.copy.notSent", said), { action });
      }
      return true;
    },
    [t, queryClient, navigate, send],
  );
}
