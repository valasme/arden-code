import { memo, type ReactNode, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { useOwnMenu } from "@/features/contextMenu/ownMenus";
import { useFormatters } from "@/features/settings/useFormatters";
import type { AgentKind, Turn } from "@/ipc/bindings";
import { cn } from "@/lib/utils";

import type { AnswerHandler } from "./items/ApprovalItem";
import { replyItems } from "./items/itemLine";
import { ItemView } from "./items/ItemView";
import type { PlanHandler } from "./items/PlanItem";
import type { QuestionsHandler } from "./items/QuestionsItem";
import { MessageTime } from "./MessageTime";
import { replyStateOf } from "./replyState";
import { firstLine, rewindBlock, type SessionBlock } from "./rewind/rewindBlock";
import { TurnMenu } from "./rewind/TurnMenu";

/**
 * What heads a turn the agent started by itself, in place of the person's message (ADR 0077): a
 * line that says background work finished, and what each piece of it found.
 */
function BackgroundWorkFinished({
  summaries,
  time,
  className,
}: {
  summaries: readonly string[];
  time: ReactNode;
  className: string | undefined;
}) {
  const { t } = useTranslation();
  const heading = useId();

  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <h3 id={heading} className="flex items-center gap-3 text-xs text-muted-foreground">
        <span aria-hidden className="h-px flex-1 bg-border" />
        {t("sessions.backgroundWork.finished")}
        <span aria-hidden className="h-px flex-1 bg-border" />
      </h3>
      {summaries.length > 0 ? (
        <ul
          aria-labelledby={heading}
          className="flex flex-col gap-0.5 text-sm break-words whitespace-pre-wrap text-muted-foreground"
        >
          {summaries.map((summary, index) => (
            // The same summary can come twice; the order never changes.
            // oxlint-disable-next-line react/no-array-index-key
            <li key={index}>{summary}</li>
          ))}
        </ul>
      ) : null}
      <div className="flex justify-end">{time}</div>
    </div>
  );
}

/** The id of a turn's heading, which names its article in the transcript (F-309). */
export const turnHeadingId = (turnId: string) => `turn-heading-${turnId}`;

/** The most characters of a message its turn's heading repeats. */
const HEADING_LENGTH = 80;

/**
 * One message and the reply to it (ADR 0032): the person's message is a filled block at the end of
 * the line, and the reply follows under the agent's name, with no box around it. In a Claude
 * session, the message has a menu with Rewind to here… (ADR 0071). A turn the agent started by
 * itself has, in place of a message, a line that says background work finished (ADR 0077).
 */
export const TurnView = memo(function TurnView({
  turn,
  agent,
  arriving = false,
  onDrawn,
  onAnswer,
  onAnswerQuestions,
  onAnswerPlan,
  rewindBlocked = null,
  onRewind,
  onSaveUnreadable,
}: {
  turn: Turn;
  agent: AgentKind;
  /** Whether it was added while the session is open, and is drawn for the first time. */
  arriving?: boolean;
  /** Called once an arriving turn is drawn. */
  onDrawn?: () => void;
  onAnswer: AnswerHandler;
  onAnswerQuestions: QuestionsHandler;
  onAnswerPlan: PlanHandler;
  /** Why no message of the session can be rewound to now, if anything stops it. */
  rewindBlocked?: SessionBlock | null;
  /** Opens the rewind dialog for a message; none where the agent cannot rewind. */
  onRewind?: (turnId: string) => void;
  /** Saves a turn that could not be read, as it is in the sessions file (ADR 0101). */
  onSaveUnreadable?: (turnId: string) => void;
}) {
  const { t } = useTranslation();
  const formatters = useFormatters();
  const reply = replyStateOf(turn);
  const time = new Date(turn.startedAt);
  const [menu, setMenu] = useState({ open: false, viaKeyboard: false });
  // A turn the agent started by itself has no message to go back before (ADR 0077).
  const rewindTo = turn.origin.kind === "message" ? onRewind : undefined;
  // A right click on the message, or Shift+F10 while the focus is in it, opens its menu (#237).
  const ownMenu = useOwnMenu(
    rewindTo
      ? (viaKeyboard) => {
          setMenu({ open: true, viaKeyboard });
        }
      : undefined,
  );
  // A turn that could not be read has no time (ADR 0085): it is left out, not shown as an error.
  const startTime = Number.isNaN(time.getTime()) ? null : <MessageTime sentAt={turn.startedAt} />;

  // A turn that is new comes in, and so does an item added to a turn that is there (ADR 0110). The
  // class stays, as taking it away would end the move halfway.
  const [isNew] = useState(arriving);
  const comesIn = isNew ? "comes-in" : undefined;
  const [firstItems] = useState(() => new Set(turn.items.map((item) => item.id)));
  useEffect(() => {
    if (isNew) onDrawn?.();
  }, [isNew, onDrawn]);

  // Each turn is a section of the page under its h1, the session's name, and its article is named
  // by its message and its time (F-309); "You" and the agent's name are headings under it.
  const said = firstLine(turn.prompt);
  const shortened = said.length > HEADING_LENGTH ? `${said.slice(0, HEADING_LENGTH)}…` : said;
  const when = Number.isNaN(time.getTime()) ? null : formatters.dateTime(time);
  const subject =
    turn.origin.kind === "backgroundWork" ? t("sessions.turnHeading.backgroundWork") : shortened;
  const heading = (
    <h2 id={turnHeadingId(turn.id)} className="sr-only">
      {when === null ? subject : t("sessions.turnHeading.timed", { subject, time: when })}
    </h2>
  );

  return (
    <div className="flex flex-col gap-3 py-5">
      {heading}
      {turn.origin.kind === "backgroundWork" ? (
        <BackgroundWorkFinished
          summaries={turn.origin.summaries}
          time={startTime}
          className={comesIn}
        />
      ) : (
        <div ref={ownMenu} className={cn("group/turn flex flex-col items-end gap-1", comesIn)}>
          <h3 className="sr-only">{t("sessions.you")}</h3>
          <p className="max-w-[85%] rounded-xl bg-muted px-3 py-2 text-base break-words whitespace-pre-wrap">
            {turn.prompt}
          </p>
          <div className="flex items-center gap-1">
            {rewindTo ? (
              <TurnMenu
                prompt={turn.prompt}
                blocked={rewindBlock(rewindBlocked, turn)}
                open={menu.open}
                onFirstItem={menu.viaKeyboard}
                onOpenChange={(open) => {
                  setMenu({ open, viaKeyboard: false });
                }}
                onRewind={() => {
                  rewindTo(turn.id);
                }}
              />
            ) : null}
            {startTime}
          </div>
        </div>
      )}
      <div className={cn("flex flex-col", comesIn)}>
        <h3 className="mb-1 text-xs font-medium text-muted-foreground">
          {t(`agents.${agent}.name`)}
        </h3>
        <div className={replyItems}>
          {turn.items.map((item, index) => (
            <ItemView
              key={item.id}
              item={item}
              streaming={
                turn.status === "running" &&
                (item.type !== "thinking" || index === turn.items.length - 1)
              }
              isNew={!firstItems.has(item.id)}
              agent={agent}
              onAnswer={onAnswer}
              onAnswerQuestions={onAnswerQuestions}
              onAnswerPlan={onAnswerPlan}
              {...(onSaveUnreadable
                ? {
                    onSaveTurn: () => {
                      onSaveUnreadable(turn.id);
                    },
                  }
                : {})}
            />
          ))}
        </div>
        {reply === "replying" ? (
          <output className="mt-2 block text-xs text-muted-foreground">
            {t(`agents.${agent}.replying`)}
          </output>
        ) : null}
        {/* Not a live region: the reply announcer already speaks for a request (ADR 0027). */}
        {reply === "waiting" ? (
          <p className="mt-2 text-xs text-muted-foreground">{t(`agents.${agent}.waiting`)}</p>
        ) : null}
        {turn.status === "failed" ? (
          <p className="mt-2 text-xs text-destructive">{t("sessions.stopped")}</p>
        ) : null}
      </div>
    </div>
  );
});
