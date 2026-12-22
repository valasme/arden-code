import { CircleAlertIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { AppError } from "@/ipc/bindings";
import { errorWords } from "@/lib/errorWords";
import { cn } from "@/lib/utils";

import { OpensInPlace } from "./OpensInPlace";

/**
 * Why something could not be done, in place: what happened, what to do (the code's own action,
 * unless the page has a better one), the program's own words when there are some, and the code. It
 * opens where it is (ADR 0110), and is announced at once.
 */
export function ErrorNote({
  error,
  action,
  ownWords,
  className,
}: {
  error: AppError;
  action?: string | undefined;
  ownWords?: string | null | undefined;
  className?: string;
}) {
  // Its words change with the language.
  useTranslation();

  return (
    <OpensInPlace role="alert" className={cn("flex items-start gap-2", className)}>
      <CircleAlertIcon
        aria-hidden
        className="mt-0.5 size-[1.15em] shrink-0 text-destructive"
        strokeWidth={1.5}
      />
      <div className="flex min-w-0 flex-col gap-1 break-words">
        <p className="font-medium">{errorWords(error.code, "what")}</p>
        <p>{action ?? errorWords(error.code, "action")}</p>
        {ownWords ? <p className="font-mono text-muted-foreground">{ownWords}</p> : null}
        <p className="text-2xs text-muted-foreground">{error.code}</p>
      </div>
    </OpensInPlace>
  );
}
