import { use, useState } from "react";

import type { AgentKind, Item } from "@/ipc/bindings";
import { cn } from "@/lib/utils";

import { TranscriptViewContext } from "../transcriptView";
import { ApprovalItem, type AnswerHandler } from "./ApprovalItem";
import { ErrorItem } from "./ErrorItem";
import { FileChangeItem } from "./FileChangeItem";
import { FoldersItem } from "./FoldersItem";
import { MarkdownText } from "./MarkdownText";
import { type PlanHandler, PlanItem } from "./PlanItem";
import { type QuestionsHandler, QuestionsItem } from "./QuestionsItem";
import { StatusItem } from "./StatusItem";
import { useSteadyText } from "./steadyText";
import { ThinkingItem } from "./ThinkingItem";
import { ToolCallItem } from "./ToolCallItem";

interface ItemViewProps {
  item: Item;
  /** Whether the item may still grow. */
  streaming: boolean;
  /** Whether it was added to a turn that is already on the page: then it comes in (ADR 0110). */
  isNew?: boolean;
  /** The agent that replied. */
  agent: AgentKind;
  /** Hands the person's answer to an approval request back to the agent. */
  onAnswer: AnswerHandler;
  /** Hands the person's answers to the agent's questions back to it. */
  onAnswerQuestions: QuestionsHandler;
  /** Hands the person's answer to the agent's plan back to it. */
  onAnswerPlan: PlanHandler;
  /** Saves the turn as it is in the sessions file, when it could not be read (ADR 0101). */
  onSaveTurn?: () => void;
}

/** An agent's text, shown at a steady pace while it streams in (#132). */
function TextItem({ text, streaming }: { text: string; streaming: boolean }) {
  const shown = useSteadyText(text);
  // Still drawn as streaming while it catches up, so unfinished Markdown is handled the same way.
  return <MarkdownText text={shown} streaming={streaming || shown.length < text.length} />;
}

/** An item, drawn as what it is. */
function ItemContent({
  item,
  streaming,
  agent,
  onAnswer,
  onAnswerQuestions,
  onAnswerPlan,
  onSaveTurn,
}: Omit<ItemViewProps, "isNew">) {
  switch (item.type) {
    case "text":
      return <TextItem text={item.text} streaming={streaming} />;
    case "thinking":
      return <ThinkingItem text={item.text} streaming={streaming} />;
    case "toolCall":
      return (
        <ToolCallItem
          name={item.name}
          input={item.input}
          status={item.status}
          output={item.output}
        />
      );
    case "fileChange":
      return (
        <FileChangeItem
          path={item.path}
          change={item.change}
          added={item.added}
          removed={item.removed}
          body={item.body ?? null}
        />
      );
    case "error":
      return (
        <ErrorItem
          message={item.message}
          code={item.code ?? null}
          {...(item.code === "ARD-AGT-040" && onSaveTurn ? { onSave: onSaveTurn } : {})}
        />
      );
    case "approval":
      return (
        <ApprovalItem
          id={item.id}
          agent={agent}
          action={item.action}
          subject={item.subject}
          detail={item.detail}
          rule={item.rule}
          folder={item.folder ?? null}
          state={item.state}
          onAnswer={onAnswer}
        />
      );
    case "questions":
      return (
        <QuestionsItem
          id={item.id}
          agent={agent}
          questions={item.questions}
          answers={item.answers}
          state={item.state}
          onAnswer={onAnswerQuestions}
        />
      );
    case "plan":
      return (
        <PlanItem
          id={item.id}
          agent={agent}
          plan={item.plan}
          feedback={item.feedback}
          state={item.state}
          onAnswer={onAnswerPlan}
        />
      );
    case "folders":
      return <FoldersItem change={item.change} />;
  }
  return <StatusItem kind={item.kind} />;
}

/**
 * One part of an agent's reply. Text stays steady as it streams in (ADR 0049), so it is there at
 * once; so is thinking that shows its text.
 */
export function ItemView({ isNew = false, ...props }: ItemViewProps) {
  const view = use(TranscriptViewContext);
  const streams =
    props.item.type === "text" || (props.item.type === "thinking" && view !== "normal");
  // An item keeps the box it came in, whatever is drawn in it later, so it comes in once.
  const [comes] = useState(isNew && !streams);

  if (props.item.type === "thinking" && !props.streaming && !props.item.text.trim()) return null;

  return (
    <div className={cn(comes && "comes-in")}>
      <ItemContent {...props} />
    </div>
  );
}
