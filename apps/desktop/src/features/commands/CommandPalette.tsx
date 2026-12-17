import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { defaultFilter } from "cmdk";
import { MessageSquareIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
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

import { type SessionTarget, useCommands } from "./CommandsProvider";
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

/**
 * What an item in the palette is known by: a command's id or a session's, never its words, which
 * two items can share in a translation.
 */
const sessionPrefix = "session:";
const commandPrefix = "command:";
const sessionValue = (id: string) => `${sessionPrefix}${id}`;
const commandValue = (id: string) => `${commandPrefix}${id}`;

/**
 * Commands are scored by the palette's own filter, on their words, which are their keywords.
 * Sessions were filtered already (`paletteSessions`), so each one that is listed gets the same
 * small score: they stay after the commands, the most recently used first.
 */
function filter(value: string, search: string, keywords?: string[]): number {
  if (value.startsWith(sessionPrefix)) return 0.001;
  const [label = "", ...more] = keywords ?? [];
  return defaultFilter(label, search, more);
}

/** A session the palette offers: choosing it opens the session. */
function SessionItem({ session, onOpen }: { session: PaletteSession; onOpen: () => void }) {
  const { t } = useTranslation();

  return (
    <CommandItem
      value={sessionValue(session.id)}
      // The session, then its project: the name holds what the row shows (WCAG 2.5.3).
      aria-label={t("palette.session", { session: session.name, project: session.project })}
      onSelect={onOpen}
    >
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
 */
export function CommandPalette() {
  const { t } = useTranslation();
  const open = useOverlayStore((state) => state.paletteOpen);
  const setOpen = useOverlayStore((state) => state.setPaletteOpen);
  const { commandsFor, targetNow, run } = useCommands();
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  // The session the palette's commands act on is held as it opens, before the focus moves into
  // it: the commands it lists and the one it runs agree (#327).
  const [target, setTarget] = useState<SessionTarget | null>(null);
  if (open && target === null) setTarget(targetNow());
  // However it closes, from Esc or a chosen row, it opens empty next time.
  if (!open && target !== null) {
    setTarget(null);
    setSearch("");
  }
  const enabled = target === null ? [] : commandsFor(target).filter((command) => command.enabled);
  const { data: list = noSessions } = useQuery(sessionListQuery);
  // Named and sorted once for each session list; a keystroke only filters (#327).
  const untitled = t("sessions.untitled");
  const index = useMemo(() => paletteIndex(list, untitled), [list, untitled]);
  const found = paletteSessions(index, search);
  const openSession = (id: string) => {
    setOpen(false);
    void navigate({ to: "/session/$id", params: { id } });
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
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
        <Command filter={filter} className="min-h-0 flex-1">
          <CommandInput
            placeholder={t("palette.placeholder")}
            value={search}
            onValueChange={setSearch}
          />
          <CommandList>
            <CommandEmpty>{t("palette.empty")}</CommandEmpty>
            {commandGroups.map((group) => (
              <CommandGroup key={group} heading={t(`commandGroups.${group}`)}>
                {enabled
                  .filter((command) => command.group === group)
                  .map((command) => {
                    const Icon = command.icon;
                    const label = t(command.labelKey);
                    const [shortcut] = command.shortcuts;
                    return (
                      <CommandItem
                        key={command.id}
                        value={commandValue(command.id)}
                        keywords={[label]}
                        onSelect={() => {
                          setOpen(false);
                          if (target !== null) run(command.id, target);
                        }}
                      >
                        <Icon
                          aria-hidden
                          className="size-4 text-muted-foreground"
                          strokeWidth={1.5}
                        />
                        {label}
                        {shortcut ? (
                          <Kbd data-slot="command-shortcut" className="ms-auto">
                            {formatShortcut(shortcut)}
                          </Kbd>
                        ) : null}
                      </CommandItem>
                    );
                  })}
              </CommandGroup>
            ))}
            {found.recent.length > 0 ? (
              <CommandGroup heading={t("palette.sessions")}>
                {found.recent.map((session) => (
                  <SessionItem
                    key={session.id}
                    session={session}
                    onOpen={() => {
                      openSession(session.id);
                    }}
                  />
                ))}
              </CommandGroup>
            ) : null}
            {found.archived.length > 0 ? (
              <CommandGroup heading={t("palette.archived")}>
                {found.archived.map((session) => (
                  <SessionItem
                    key={session.id}
                    session={session}
                    onOpen={() => {
                      openSession(session.id);
                    }}
                  />
                ))}
              </CommandGroup>
            ) : null}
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
