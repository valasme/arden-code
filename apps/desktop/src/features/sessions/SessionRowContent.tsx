import { Loader2Icon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useFormatters } from "@/features/settings/useFormatters";
import type { RowDetail, SessionSummary } from "@/ipc/bindings";
import { useMinuteClock } from "@/lib/minuteClock";

import { agentIcons } from "./agentIcons";
import { useModelName } from "./ModelMenu";
import { useClaudeCatalog } from "./useClaudeCatalog";
import { type ReplyState, useReplyState } from "./replyState";

/** The spinner of a running reply, or the dot of one that waits. The … button takes its place. */
function ReplyMark({ state }: { state: ReplyState }) {
  const behindMenu = "group-focus-within/row:invisible group-hover/row:invisible";
  if (state === "replying") {
    return (
      <Loader2Icon
        aria-hidden
        data-reply-mark={state}
        className={`size-3.5 shrink-0 animate-spin text-muted-foreground ${behindMenu}`}
        strokeWidth={1.5}
      />
    );
  }
  if (state === "waiting") {
    return (
      <span
        aria-hidden
        data-reply-mark={state}
        className={`me-1 size-2 shrink-0 rounded-full bg-sidebar-foreground forced-colors:bg-[CanvasText] ${behindMenu}`}
      />
    );
  }
  return null;
}

/**
 * The inside of a session's row (#239): its title and the mark of its reply, which shows at every
 * Row detail so no session waits unseen (#397); from Status its agent's icon too, and at Details its
 * model, when it was last used and its turns under them. The row is named by its title alone; the
 * rest is its description, in the element `descriptionId`.
 */
export function SessionRowContent({
  session,
  title,
  detail,
  descriptionId,
}: {
  session: SessionSummary;
  title: string;
  detail: RowDetail;
  descriptionId: string;
}) {
  const { t } = useTranslation();
  const formatters = useFormatters();
  const now = useMinuteClock(detail === "details");
  const reply = useReplyState(session.id);
  const { models } = useClaudeCatalog(false, session.projectId);
  const modelName = useModelName();
  const Icon = agentIcons[session.agent];

  const facts =
    detail === "details"
      ? [
          session.model ? modelName(session.model, models) : null,
          formatters.lastUsed(new Date(session.updatedAt), now),
          session.turns > 0
            ? t("sidebar.turns", {
                count: session.turns,
                formatted: formatters.number(session.turns),
              })
            : null,
        ].filter((fact) => fact !== null)
      : [];
  const description = [
    detail === "title" ? null : t(`agents.${session.agent}.name`),
    reply === null ? null : t(`sidebar.reply.${reply}`),
    ...facts,
  ].filter((part) => part !== null);

  const icon = (
    <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
  );
  const titleLine = (
    <>
      <span className="min-w-0 flex-1 truncate">{title}</span>
      <ReplyMark state={reply} />
    </>
  );

  return (
    <>
      {detail === "details" ? (
        <>
          <span className="self-start pt-0.5">{icon}</span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-2">{titleLine}</span>
            {/* One line high: a fact that does not fit wraps out of sight, so the line drops whole
                facts from its end, and only the first is cut off with "…" when even it is too long. */}
            <span
              aria-hidden
              data-facts
              className="flex h-4 flex-wrap overflow-hidden text-xs text-muted-foreground"
            >
              {facts.map((fact, index) =>
                index === 0 ? (
                  <span key={fact} className="max-w-full truncate">
                    {fact}
                  </span>
                ) : (
                  <span key={fact} className="whitespace-pre">{` · ${fact}`}</span>
                ),
              )}
            </span>
          </span>
        </>
      ) : (
        <>
          {detail === "status" ? icon : null}
          {titleLine}
        </>
      )}
      <span id={descriptionId} hidden>
        {description.join(" · ")}
      </span>
    </>
  );
}
