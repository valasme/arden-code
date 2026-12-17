import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ScrollRegion } from "@/components/ScrollRegion";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { FilesRefusal, RewindPreview, RewindScope, TurnsRefusal } from "@/ipc/bindings";

import { firstLine } from "./rewindBlock";

/** The three things a rewind can take back, in the order they are offered (ADR 0071, #232). */
export const rewindScopes = [
  "turnsAndFiles",
  "turnsOnly",
  "filesOnly",
] as const satisfies readonly RewindScope[];

/** Whether a rewind takes back the turns. */
export const withTurns = (scope: RewindScope) => scope !== "filesOnly";
/** Whether a rewind puts back the files. */
export const withFiles = (scope: RewindScope) => scope !== "turnsOnly";

/** Why a choice cannot be made, from the dry run: the turns' reason first, then the files'. */
function refusalOf(
  scope: RewindScope,
  turns: TurnsRefusal | null,
  files: FilesRefusal | null,
): { turns: TurnsRefusal } | { files: FilesRefusal } | null {
  if (withTurns(scope) && turns) return { turns };
  if (withFiles(scope) && files) return { files };
  return null;
}

/** At most this many of the turns or the files that go are drawn; the rest are counted (#291). */
const DRAWN = 100;

/**
 * The turns or the files that go: a list that scrolls by itself, named by its heading, of the first
 * hundred, and how many more go after them.
 */
function GoingList({
  labelledBy,
  entries,
  mono = false,
}: {
  labelledBy: string;
  entries: readonly { key: string; text: string }[];
  mono?: boolean;
}) {
  const { t } = useTranslation();
  const more = entries.length - DRAWN;
  return (
    <>
      <ScrollRegion aria-labelledby={labelledBy} className="max-h-24">
        <ul
          aria-labelledby={labelledBy}
          className={
            mono
              ? "flex flex-col font-mono text-muted-foreground"
              : "flex flex-col text-muted-foreground"
          }
        >
          {entries.slice(0, DRAWN).map((entry) => (
            <li key={entry.key} className="truncate">
              {entry.text}
            </li>
          ))}
        </ul>
      </ScrollRegion>
      {more > 0 ? (
        <p className="text-muted-foreground">{t("sessions.rewind.more", { number: more })}</p>
      ) : null}
    </>
  );
}

/** The rewind dialog's question, with the dry run's answer once it is in (ADR 0071). */
export function RewindDialog({
  message,
  preview,
  nameOf,
  onRewind,
  onClose,
  returnFocusTo,
}: {
  /** The text of the message rewound to. */
  message: string;
  /** What the dry run said; none while it runs. */
  preview: RewindPreview | undefined;
  /** How a turn that goes is named, by its id: by its message's first line, or as background work
   * that finished (ADR 0077). */
  nameOf: (turnId: string) => string | undefined;
  /** Rewinds; the promise ends when the rewind has, done or not. */
  onRewind: (scope: RewindScope) => Promise<void>;
  /** What gets the focus back when the dialog closes, when not what had it as it opened. */
  returnFocusTo?: Element | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [picked, setPicked] = useState<RewindScope | undefined>(undefined);
  const turnsRefusal = preview?.turnsRefusal ?? null;
  const filesRefusal = preview?.files.kind === "notRewindable" ? preview.files.refusal : null;
  const allowed = (scope: RewindScope) =>
    preview !== undefined && refusalOf(scope, turnsRefusal, filesRefusal) === null;
  // The first choice that can be made is chosen, until the person chooses another.
  const scope = picked ?? rewindScopes.find(allowed);

  const describe = (choice: RewindScope) => {
    const refusal = refusalOf(choice, turnsRefusal, filesRefusal);
    if (!refusal) return t(`sessions.rewind.choices.${choice}Detail`);
    if ("turns" in refusal) return t(`sessions.rewind.turnsRefusal.${refusal.turns}`);
    const files = refusal.files;
    switch (files.kind) {
      case "unreachable": {
        return t("sessions.rewind.filesRefusal.unreachable", {
          what: t(`errors.${files.code}.what`),
        });
      }
      case "refused": {
        return t("sessions.rewind.filesRefusal.refused", { reason: files.reason });
      }
      default: {
        return t(`sessions.rewind.filesRefusal.${files.kind}`);
      }
    }
  };

  return (
    <ConfirmDialog
      open
      wide
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("sessions.rewind.title")}
      description={t("sessions.rewind.description", { message: firstLine(message) })}
      confirmLabel={t("sessions.rewind.confirm")}
      destructive
      confirmDisabled={scope === undefined}
      onConfirm={() => (scope ? onRewind(scope) : undefined)}
      {...(returnFocusTo ? { returnFocusTo } : {})}
    >
      <RadioGroup
        value={scope ?? ""}
        aria-label={t("sessions.rewind.what")}
        onValueChange={(value) => {
          setPicked(rewindScopes.find((candidate) => candidate === value));
        }}
      >
        {rewindScopes.map((choice) => (
          <div key={choice} className="flex items-start gap-3 py-1">
            <RadioGroupItem
              id={`${id}-${choice}`}
              value={choice}
              className="mt-0.5"
              disabled={!allowed(choice)}
            />
            <label htmlFor={`${id}-${choice}`} className="flex flex-col gap-0.5">
              <span className="text-sm text-foreground">
                {t(`sessions.rewind.choices.${choice}`)}
              </span>
              {preview ? (
                <span className="text-xs text-muted-foreground">{describe(choice)}</span>
              ) : null}
            </label>
          </div>
        ))}
      </RadioGroup>
      {preview ? (
        <div className="flex flex-col gap-3">
          <section className="flex flex-col gap-1">
            <h3 id={`${id}-turns`} className="font-medium">
              {t("sessions.rewind.turnsGo", { count: preview.turnIds.length })}
            </h3>
            <GoingList
              labelledBy={`${id}-turns`}
              entries={preview.turnIds.map((turnId) => ({
                key: turnId,
                text: nameOf(turnId) ?? "",
              }))}
            />
          </section>
          {preview.files.kind === "rewindable" ? (
            <section className="flex flex-col gap-1">
              {preview.files.files.length === 0 ? (
                <h3 className="font-medium">{t("sessions.rewind.noFiles")}</h3>
              ) : (
                <>
                  <h3 className="flex gap-2 font-medium">
                    {t("sessions.rewind.filesGo", { count: preview.files.files.length })}
                    {/* The lines as Changes writes them; the list's name says them in words. */}
                    <span aria-hidden className="tabular-nums text-muted-foreground">
                      +{preview.files.insertions} −{preview.files.deletions}
                    </span>
                  </h3>
                  <span id={`${id}-files`} hidden>
                    {`${t("sessions.rewind.filesGo", { count: preview.files.files.length })}, ${t(
                      "items.file.lines",
                      { added: preview.files.insertions, removed: preview.files.deletions },
                    )}`}
                  </span>
                  <GoingList
                    labelledBy={`${id}-files`}
                    entries={preview.files.files.map((file) => ({ key: file, text: file }))}
                    mono
                  />
                </>
              )}
            </section>
          ) : null}
          <p className="text-muted-foreground">{t("sessions.rewind.onlyClaude")}</p>
          <p className="font-medium">{t("sessions.rewind.final")}</p>
        </div>
      ) : (
        <p role="status" className="text-muted-foreground">
          {t("sessions.rewind.reading")}
        </p>
      )}
    </ConfirmDialog>
  );
}
