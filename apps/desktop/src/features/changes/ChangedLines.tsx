import { useTranslation } from "react-i18next";

import type { ChangeBody, ChangeLine } from "@/ipc/bindings";
import { cn } from "@/lib/utils";

/**
 * Each line starts with what it is, so color is never the only sign (ADR 0070), and a screen reader
 * says Added or Removed in place of the mark.
 */
const markers = { added: "+", removed: "−", context: " " } as const;

const tints = {
  added: "bg-line-added",
  removed: "bg-line-removed",
  context: "",
} as const;

/**
 * What a changed file opens to: its lines in hunks, each line marked + or − as well as tinted, or
 * why they aren't shown. A Changes row and a reply's file change both open to it (ADR 0073).
 *
 * A line too long to fit scrolls sideways, so the lines are a stop on the Tab key for a person who
 * scrolls with the keyboard. With a `label`, they are a region of that name; a Changes row is one
 * already.
 */
export function ChangedLines({ body, label }: { body: ChangeBody; label?: string }) {
  const { t } = useTranslation();
  if (body.body === "binary") {
    return <p className="px-3 py-2 text-muted-foreground">{t("changes.binary")}</p>;
  }
  if (body.body === "tooLarge") {
    return <p className="px-3 py-2 text-muted-foreground">{t("changes.tooLarge")}</p>;
  }
  if (body.body === "unreadable") {
    return (
      <p className="px-3 py-2 text-muted-foreground">
        {t("changes.unreadable", { cause: body.cause })}
      </p>
    );
  }
  if (body.hunks.length === 0) {
    return <p className="px-3 py-2 text-muted-foreground">{t("changes.noLines")}</p>;
  }
  return (
    // A whole pixel per line, so what follows never sits at a fraction of one.
    <div
      tabIndex={0}
      // Not a landmark: a session can change one file many times (#400).
      role={label === undefined ? undefined : "group"}
      aria-label={label}
      className="overflow-x-auto py-1 font-mono leading-4 [font-variant-ligatures:none]"
    >
      {body.hunks.map((hunk, index) => (
        // A file's hunks never move, so where each sits is who it is.
        // oxlint-disable-next-line react/no-array-index-key
        <div key={index} className="min-w-max">
          <p className="px-3 py-1 text-muted-foreground">{hunk.header}</p>
          {hunk.lines.map((line, lineIndex) => (
            // oxlint-disable-next-line react/no-array-index-key
            <Line key={lineIndex} line={line} />
          ))}
        </div>
      ))}
    </div>
  );
}

function Line({ line }: { line: ChangeLine }) {
  const { t } = useTranslation();
  if (line.kind === "noNewline") {
    // Git's note on the line before it: that line ends its file without a newline.
    return (
      <div data-line={line.kind} className="px-3 pl-6 font-sans text-muted-foreground italic">
        {t("changes.noNewline")}
      </div>
    );
  }
  return (
    <div data-line={line.kind} className={cn("whitespace-pre px-3", tints[line.kind])}>
      {/* The mark is seen; what it means is read out instead. */}
      {line.kind === "context" ? null : (
        <span className="sr-only select-none">{`${t(`changes.line.${line.kind}`)} `}</span>
      )}
      <span data-marker aria-hidden className="inline-block w-3 select-none">
        {markers[line.kind]}
      </span>
      {/* Without a selectable break, copying skips a row whose only content is its mark. */}
      {line.text === "" ? <br /> : line.text}
    </div>
  );
}
