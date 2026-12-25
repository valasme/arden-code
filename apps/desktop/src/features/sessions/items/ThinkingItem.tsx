import { use } from "react";
import { useTranslation } from "react-i18next";

import { Chevron } from "@/components/Chevron";
import { useDisclosure } from "@/lib/disclosure";
import { cn } from "@/lib/utils";

import { TranscriptViewContext } from "../transcriptView";
import { itemLine } from "./itemLine";

/**
 * The agent's thinking summary: folded away until the person opens it in the Normal view, and open in the
 * Thinking and Verbose views (ADR 0051).
 */
export function ThinkingItem({ text, streaming }: { text: string; streaming: boolean }) {
  const { t } = useTranslation();
  const view = use(TranscriptViewContext);
  const disclosure = useDisclosure(view !== "normal");

  if (!text.trim()) {
    return <p className={cn(itemLine, "text-muted-foreground")}>{t("items.thinking.running")}</p>;
  }

  return (
    <details {...disclosure} data-item="thinking" className={cn(itemLine, "text-muted-foreground")}>
      <summary
        title={t("items.thinking.summary")}
        className="flex min-h-6 list-none items-center gap-2 select-none hover:text-foreground [&::-webkit-details-marker]:hidden"
      >
        <Chevron />
        {streaming ? t("items.thinking.running") : t("items.thinking.done")}
      </summary>
      <p className="ps-5.5 pt-1 pb-0.5 whitespace-pre-wrap">{text}</p>
    </details>
  );
}
