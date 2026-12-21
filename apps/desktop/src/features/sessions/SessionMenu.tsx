import { useQuery } from "@tanstack/react-query";
import { EyeIcon } from "lucide-react";
import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  useWhileOpen,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { useShortcutsOf } from "@/features/commands/CommandsProvider";
import { type CommandId, definitionOf } from "@/features/commands/registry";
import { formatShortcut } from "@/features/commands/shortcuts";
import type { SessionSummary } from "@/ipc/bindings";
import { noSessions, sessionListQuery } from "@/ipc/queries";
import { cn } from "@/lib/utils";

import { useReplyState } from "./replyState";
import { foldersBlocked } from "./SessionFolders";
import { findSession } from "./sessionList";
import { transcriptViews, useTranscriptView, useTranscriptViewsStore } from "./transcriptView";
import { actionsFor, type SessionAction, useSessionActions } from "./useSessionActions";

/** Each action's words in the menu, and the command that does the same for the open session. */
const items = {
  link: { labelKey: "sessions.actions.link", command: "session.newLinked" },
  copy: { labelKey: "sessions.actions.copy", command: "session.copy" },
  addFolder: { labelKey: "sessions.actions.addFolder", command: "session.addFolder" },
  moveFolder: { labelKey: "sessions.actions.moveFolder", command: "session.moveFolder" },
  rename: { labelKey: "sessions.actions.rename", command: "session.rename" },
  pin: { labelKey: "sessions.actions.pin", command: "session.pin" },
  unpin: { labelKey: "sessions.actions.unpin", command: "session.unpin" },
  archive: { labelKey: "sessions.actions.archive", command: "session.archive" },
  unarchive: { labelKey: "sessions.actions.unarchive", command: "session.unarchive" },
  delete: { labelKey: "sessions.actions.delete", command: "session.delete" },
} as const satisfies Record<SessionAction, { labelKey: string; command: CommandId }>;

function SessionMenuItem({
  action,
  session,
  onChoose,
}: {
  action: SessionAction;
  session: SessionSummary;
  onChoose: (action: SessionAction) => void;
}) {
  const { t } = useTranslation();
  const { labelKey, command } = items[action];
  const { icon: Icon } = definitionOf(command);
  const [shortcut] = useShortcutsOf(command);
  const reply = useReplyState(session.id);
  // A session's folders change only between replies: the item stays, saying why it waits (#298).
  const blocked =
    action === "addFolder" || action === "moveFolder"
      ? foldersBlocked(session.archivedAt !== null, reply)
      : null;
  // Deleting cannot be undone: it stands apart, in the color of destructive actions.
  const destructive = action === "delete";

  return (
    <>
      {destructive ? <DropdownMenuSeparator /> : null}
      <DropdownMenuItem
        variant={destructive ? "destructive" : "default"}
        disabled={blocked !== null}
        className={cn(
          blocked &&
            "flex-col items-start gap-0.5 data-disabled:pointer-events-auto data-disabled:opacity-100",
        )}
        onChoose={() => {
          onChoose(action);
        }}
      >
        <span className={cn("flex w-full items-center gap-2", blocked && "text-muted-foreground")}>
          <Icon
            aria-hidden
            className={destructive ? "size-4" : "size-4 text-muted-foreground"}
            strokeWidth={1.5}
          />
          {t(labelKey)}
          {shortcut ? <Kbd className="ms-auto">{formatShortcut(shortcut)}</Kbd> : null}
        </span>
        {blocked ? (
          <span className="ps-6 text-xs text-muted-foreground">
            {t(`sessions.folders.blocked.${blocked}`)}
          </span>
        ) : null}
      </DropdownMenuItem>
    </>
  );
}

/**
 * The items of a session's menu, those that apply to it now, with the shortcut of the command that
 * does the same. Whoever draws the menu runs the one that is chosen.
 */
export function SessionMenuItems({
  session,
  onChoose,
}: {
  session: SessionSummary | undefined;
  onChoose: (action: SessionAction) => void;
}) {
  const shown = useWhileOpen(session);
  if (!shown) return null;
  return (
    <>
      {actionsFor(shown).map((action) => (
        <SessionMenuItem key={action} action={action} session={shown} onChoose={onChoose} />
      ))}
    </>
  );
}

/** How much of its replies the session shows, chosen for it alone (ADR 0051). */
function TranscriptViewMenu({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const view = useTranscriptView(sessionId);
  const choose = useTranscriptViewsStore((state) => state.choose);

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <EyeIcon aria-hidden className="size-4 text-muted-foreground" strokeWidth={1.5} />
        {t("transcriptView.label")}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuRadioGroup
          value={view}
          onValueChange={(value) => {
            const chosen = transcriptViews.find((candidate) => candidate === value);
            if (chosen) choose(sessionId, chosen);
          }}
        >
          {transcriptViews.map((value) => (
            <DropdownMenuRadioItem key={value} value={value}>
              {t(`transcriptView.${value}`)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/**
 * A session's menu, opened by the control it wraps (ADR 0036). `onRow` says the control is on the
 * session's row in the sidebar.
 */
export function SessionMenu({
  sessionId,
  onRow = false,
  children,
}: {
  sessionId: string;
  onRow?: boolean;
  children: ReactElement;
}) {
  const { data: list = noSessions } = useQuery(sessionListQuery);
  const runAction = useSessionActions();

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger render={children} />
      <DropdownMenuContent align="end" className="min-w-48">
        <TranscriptViewMenu sessionId={sessionId} />
        <DropdownMenuSeparator />
        <SessionMenuItems
          session={findSession(list, sessionId)}
          onChoose={(action) => {
            runAction(action, sessionId, onRow);
          }}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
