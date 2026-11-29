import { memo, useState } from "react";
import { useTranslation } from "react-i18next";

import { useOwnMenu } from "@/features/contextMenu/ownMenus";
import { useFormatters } from "@/features/settings/useFormatters";
import type { AgentKind, Turn } from "@/ipc/bindings";

import type { AnswerHandler } from "./items/ApprovalItem";
import { ItemView } from "./items/ItemView";
import type { PlanHandler } from "./items/PlanItem";
import type { QuestionsHandler } from "./items/QuestionsItem";
import { rewindBlock, type SessionBlock } from "./rewind/rewindBlock";
import { TurnMenu } from "./rewind/TurnMenu";

/**
 * One message and the reply to it (ADR 0032): the person's message is a filled block at the end of
 * the line, and the reply follows under the agent's name, with no box around it. In a Claude
 * session, the message has a menu with Rewind to here… (ADR 0071).
 */
export const TurnView = memo(function TurnView({
  turn,
  agent,
  onAnswer,
  onAnswerQuestions,
  onAnswerPlan,
  rewindBlocked = null,
  onRewind,
}: {
  turn: Turn;
  agent: AgentKind;
  onAnswer: AnswerHandler;
  onAnswerQuestions: QuestionsHandler;
  onAnswerPlan: PlanHandler;
  /** Why no message of the session can be rewound to now, if anything stops it. */
  rewindBlocked?: SessionBlock | null;
  /** Opens the rewind dialog for a message; none where the agent cannot rewind. */
  onRewind?: (turnId: string) => void;
}) {
  const { t } = useTranslation();
  const formatters = useFormatters();
  const time = new Date(turn.startedAt);
  const [menuOpen, setMenuOpen] = useState(false);
  // A right click on the message, or Shift+F10 while the focus is in it, opens its menu (#237).
  const ownMenu = useOwnMenu(
    onRewind
      ? () => {
          setMenuOpen(true);
        }
      : undefined,
  );

  return (
    <div className="flex flex-col gap-3 py-5">
      <div ref={ownMenu} className="group/turn flex flex-col items-end gap-1">
        <h3 className="sr-only">{t("sessions.you")}</h3>
        <p className="max-w-[85%] rounded-xl bg-muted px-3 py-2 text-base break-words whitespace-pre-wrap">
          {turn.prompt}
        </p>
        <div className="flex items-center gap-1">
          {onRewind ? (
            <TurnMenu
              prompt={turn.prompt}
              blocked={rewindBlock(rewindBlocked, turn)}
              open={menuOpen}
              onOpenChange={setMenuOpen}
              onRewind={() => {
                onRewind(turn.id);
              }}
            />
          ) : null}
          <time dateTime={turn.startedAt} className="text-2xs text-muted-foreground">
            {formatters.dateTime(time)}
          </time>
        </div>
      </div>
      <div className="flex flex-col">
        <h3 className="mb-1 text-xs font-medium text-muted-foreground">
          {t(`agents.${agent}.name`)}
        </h3>
        {turn.items.map((item) => (
          <ItemView
            key={item.id}
            item={item}
            streaming={turn.status === "running"}
            agent={agent}
            onAnswer={onAnswer}
            onAnswerQuestions={onAnswerQuestions}
            onAnswerPlan={onAnswerPlan}
          />
        ))}
        {turn.status === "running" ? (
          <output className="mt-2 block text-xs text-muted-foreground">
            {t(`agents.${agent}.replying`)}
          </output>
        ) : null}
        {turn.status === "failed" ? (
          <p className="mt-2 text-xs text-destructive">{t("sessions.stopped")}</p>
        ) : null}
      </div>
    </div>
  );
});
