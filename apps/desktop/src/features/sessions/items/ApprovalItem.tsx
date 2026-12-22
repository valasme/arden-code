import { CheckIcon, MinusIcon, ShieldQuestionIcon, XIcon } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";

import { ErrorNote } from "@/components/ErrorNote";
import { Button } from "@/components/ui/button";
import type { AgentKind, Answer, ApprovalAction, ApprovalState } from "@/ipc/bindings";
import { cn } from "@/lib/utils";

import { itemLine } from "./itemLine";
import { useFocusAfterFold } from "./useFocusAfterFold";
import { type AnswerOutcome, useAnswering } from "./useAnswering";

/** Hands the person's answer to an approval request back to the agent, and says what became of it. */
export type AnswerHandler = (itemId: string, answer: Answer) => Promise<AnswerOutcome>;

interface ApprovalItemProps {
  id: string;
  agent: AgentKind;
  action: ApprovalAction;
  subject: string;
  detail: string | null;
  rule: string | null;
  /** The folder outside the session's folders that the request is about (ADR 0078). */
  folder: string | null;
  state: ApprovalState;
  onAnswer: AnswerHandler;
}

/** The actions whose details are the agent's own words. The others' are what it would write: code. */
const described: ReadonlySet<ApprovalAction> = new Set(["runCommand", "openPage"]);

const answeredIcons = {
  allowed: CheckIcon,
  alwaysAllowed: CheckIcon,
  allowedAndAddedFolder: CheckIcon,
  denied: XIcon,
  cancelled: MinusIcon,
} as const;

/**
 * An agent asking before it acts (ADR 0039): what it wants to do in Arden Code's words, the details
 * to decide by, and the answers. Always allow appears only when the agent suggested a rule to
 * remember, and Allow and add folder only when the request is about a folder outside the
 * session's (ADR 0078); what each of those does is said above the buttons, and the button refers
 * to it. An answer that did not reach the agent leaves the buttons, with why under them (#292).
 * Once answered, the card folds to a quiet line that says what the person decided.
 */
export function ApprovalItem({
  id,
  agent,
  action,
  subject,
  detail,
  rule,
  folder,
  state,
  onAnswer,
}: ApprovalItemProps) {
  const { t } = useTranslation();
  const headingId = useId();
  const ruleId = useId();
  const folderId = useId();
  const { answerButton, failure, hand } = useAnswering();

  const fold = useFocusAfterFold(state !== "waiting");

  if (state !== "waiting") {
    const Icon = answeredIcons[state];
    return (
      <div data-item="approval" className={itemLine} {...fold.line}>
        <div className="flex min-h-6 items-center gap-2">
          <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.5} />
          <span className="shrink-0 text-muted-foreground">
            {t(`items.approval.answered.${state}`)}
          </span>
          <code className="min-w-0 flex-1 truncate">
            {state === "allowedAndAddedFolder" && folder !== null ? folder : subject}
          </code>
        </div>
      </div>
    );
  }

  return (
    <fieldset
      aria-labelledby={headingId}
      data-item="approval"
      {...fold.card}
      className="flex flex-col gap-2 rounded-lg border border-foreground/30 px-3 py-2.5 text-sm"
    >
      <p id={headingId} className="flex items-center gap-2 font-medium">
        <ShieldQuestionIcon aria-hidden className="size-4 shrink-0" strokeWidth={1.5} />
        {t(`items.approval.asks.${action}`, { agent: t(`agents.${agent}.name`) })}
      </p>
      <code className="block rounded-md bg-muted px-2 py-1.5 font-mono text-xs break-words whitespace-pre-wrap">
        {subject}
      </code>
      {detail === null ? null : (
        <p
          className={cn(
            "text-xs break-words whitespace-pre-wrap text-muted-foreground",
            !described.has(action) && "font-mono",
          )}
        >
          {detail}
        </p>
      )}
      {rule === null ? null : (
        <p id={ruleId} className="text-xs text-muted-foreground">
          {t("items.approval.rule", { rule })}
        </p>
      )}
      {folder === null ? null : (
        <p id={folderId} className="text-xs break-all text-muted-foreground">
          {t("items.approval.folder", { folder })}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button
          size="sm"
          {...answerButton}
          onClick={() => {
            hand(() => onAnswer(id, "allow"));
          }}
        >
          {t("items.approval.allow")}
        </Button>
        {rule === null ? null : (
          <Button
            size="sm"
            variant="outline"
            {...answerButton}
            aria-describedby={ruleId}
            onClick={() => {
              hand(() => onAnswer(id, "alwaysAllow"));
            }}
          >
            {t("items.approval.alwaysAllow")}
          </Button>
        )}
        {folder === null ? null : (
          <Button
            size="sm"
            variant="outline"
            {...answerButton}
            aria-describedby={folderId}
            onClick={() => {
              hand(() => onAnswer(id, "allowAndAddFolder"));
            }}
          >
            {t("items.approval.allowAndAddFolder")}
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          {...answerButton}
          onClick={() => {
            hand(() => onAnswer(id, "deny"));
          }}
        >
          {t("items.approval.deny")}
        </Button>
      </div>
      {failure === null ? null : <ErrorNote error={failure} className="text-xs" />}
    </fieldset>
  );
}
