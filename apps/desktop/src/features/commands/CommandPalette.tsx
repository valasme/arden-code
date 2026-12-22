import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { MessageSquareIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandStatus,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogPresence,
  DialogTitle,
} from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import {
  paletteIndex,
  paletteSessions,
  type PaletteSession,
} from "@/features/sessions/sessionList";
import { noSessions, sessionListQuery } from "@/ipc/queries";
import { useOverlayStore } from "@/state/overlays";

import { type AvailableCommand, useCommands } from "./CommandsProvider";
import { byRank, rank } from "./ranking";
import { commandGroups } from "./registry";
import { formatShortcut } from "./shortcuts";

/** Keys (written as in a shortcut, such as `ArrowUp`) and what they do, along the bottom of the palette. */
function Hint({ keys, label }: { keys: readonly string[]; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      {keys.map((key) => (
        <Kbd key={key}>{formatShortcut(key)}</Kbd>
      ))}
      <span>{label}</span>
    </span>
  );
}

/** What a session's row is read as: the session, then its project, as the row shows (WCAG 2.5.3). */
function useSessionName() {
  const { t } = useTranslation();
  return (session: PaletteSession) =>
    t("palette.session", { session: session.name, project: session.project });
}

/** A session the palette offers: choosing it opens the session. */
function SessionItem({ session, onOpen }: { session: PaletteSession; onOpen: () => void }) {
  const nameOf = useSessionName();

  return (
    <CommandItem value={`session:${session.id}`} aria-label={nameOf(session)} onChoose={onOpen}>
      <MessageSquareIcon aria-hidden className="size-4 text-muted-foreground" strokeWidth={1.5} />
      <span className="min-w-0 truncate">{session.name}</span>
      {/* A space the layout ignores, so the row's text reads as two words, not one. */}{" "}
      <span className="ms-auto shrink-0 text-xs text-muted-foreground">{session.project}</span>
    </CommandItem>
  );
}

/**
 * Search for any command and run it (Ctrl+K). It reads the same registry as everything else, and
 * lists the commands in their groups (ADR 0032): wide, high on the screen, with a large search line.
 * It opens empty each time, however it closed.
 */
export function CommandPalette() {
  const open = useOverlayStore((state) => state.paletteOpen);
  return <DialogPresence>{open ? <Palette /> : null}</DialogPresence>;
}

function Palette() {
  const { t } = useTranslation();
  const setOpen = useOverlayStore((state) => state.setPaletteOpen);
  const { commandsFor, targetNow, run } = useCommands();
  const navigate = useNavigate();
  const sessionName = useSessionName();
  const [search, setSearch] = useState("");
  // The session the palette's commands act on is held as it opens, before the focus moves into
  // it: the commands it lists and the one it runs agree (#327).
  const [target] = useState(targetNow);
  const nameOf = (command: AvailableCommand) => t(command.labelKey);
  const enabled = commandsFor(target).filter((command) => command.enabled);
  // The best match first, and the group it is in before the others. The sessions come after the
  // commands, the most recently used first (ADR 0040).
  const groups = commandGroups
    .map((group) => {
      const commands = byRank(
        enabled.filter((command) => command.group === group),
        search,
        nameOf,
      );
      const [best] = commands;
      return { group, commands, best: best ? rank(nameOf(best), search) : 0 };
    })
    .filter(({ commands }) => commands.length > 0)
    .toSorted((a, b) => b.best - a.best);
  const { data: list = noSessions } = useQuery(sessionListQuery);
  // Named and sorted once for each session list; a keystroke only filters (#327).
  const untitled = t("sessions.untitled");
  const index = useMemo(() => paletteIndex(list, untitled), [list, untitled]);
  const { recent, archived } = paletteSessions(index, search);
  const names = [
    ...groups.flatMap(({ commands }) => commands.map(nameOf)),
    ...[...recent, ...archived].map(sessionName),
  ];

  return (
    <Dialog open onOpenChange={setOpen}>
      <DialogContent
        // Down from the top, and no lower than the window's foot: the list gives up its height
        // first, so at a large zoom in a small window the search line and the keys stay (#327).
        className="top-[20%] flex max-h-[calc(80dvh-1rem)] translate-y-0 flex-col gap-0 overflow-hidden p-0 shadow-lg sm:max-w-[40rem]"
        showCloseButton={false}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{t("palette.title")}</DialogTitle>
          <DialogDescription>{t("palette.description")}</DialogDescription>
        </DialogHeader>
        <Command search={search} onSearchChange={setSearch} className="min-h-0 flex-1">
          <CommandInput placeholder={t("palette.placeholder")} />
          <CommandStatus names={names} search={search} nothing={t("palette.empty")} />
          <CommandList label={t("palette.results")}>
            {groups.map(({ group, commands }) => (
              <CommandGroup key={group} heading={t(`commandGroups.${group}`)}>
                {commands.map((command) => {
                  const Icon = command.icon;
                  const [shortcut] = command.shortcuts;
                  return (
                    <CommandItem
                      key={command.id}
                      value={`command:${command.id}`}
                      onChoose={() => {
                        setOpen(false);
                        run(command.id, target);
                      }}
                    >
                      <Icon
                        aria-hidden
                        className="size-4 text-muted-foreground"
                        strokeWidth={1.5}
                      />
                      {nameOf(command)}
                      {shortcut ? <Kbd className="ms-auto">{formatShortcut(shortcut)}</Kbd> : null}
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            ))}
            {[
              { key: "recent", heading: t("palette.sessions"), sessions: recent },
              { key: "archived", heading: t("palette.archived"), sessions: archived },
            ].map(({ key, heading, sessions }) =>
              sessions.length > 0 ? (
                <CommandGroup key={key} heading={heading}>
                  {sessions.map((session) => (
                    <SessionItem
                      key={session.id}
                      session={session}
                      onOpen={() => {
                        setOpen(false);
                        void navigate({ to: "/session/$id", params: { id: session.id } });
                      }}
                    />
                  ))}
                </CommandGroup>
              ) : null,
            )}
          </CommandList>
        </Command>
        <div
          aria-hidden
          className="flex shrink-0 flex-wrap gap-x-4 gap-y-1 border-t border-border px-4 py-2 text-2xs text-muted-foreground"
        >
          <Hint keys={["ArrowUp", "ArrowDown"]} label={t("palette.hints.move")} />
          <Hint keys={["Enter"]} label={t("palette.hints.run")} />
          <Hint keys={["Escape"]} label={t("palette.hints.close")} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
