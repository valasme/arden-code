import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogPresence,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { matchesSearch } from "@/lib/search";
import { useOverlayStore } from "@/state/overlays";

import { useCommands } from "./CommandsProvider";
import { commandGroups } from "./registry";
import { formatShortcut, searchableKeys } from "./shortcuts";

/**
 * Every shortcut and the command it runs, in the command palette's groups, with a search by name or
 * by keys (#410). It opens with the Show keyboard shortcuts command: Ctrl+/ by default, or whatever
 * a person bound it to. The search starts empty each time.
 */
export function CheatSheet() {
  const open = useOverlayStore((state) => state.cheatSheetOpen);
  return <DialogPresence>{open ? <Sheet /> : null}</DialogPresence>;
}

function Sheet() {
  const { t } = useTranslation();
  const setOpen = useOverlayStore((state) => state.setCheatSheetOpen);
  const { commands } = useCommands();
  const [search, setSearch] = useState("");
  const groups = commandGroups
    .map((group) => ({
      group,
      commands: commands.filter(
        ({ group: own, labelKey, shortcuts }) =>
          own === group &&
          shortcuts.length > 0 &&
          matchesSearch({ label: t(labelKey), description: searchableKeys(shortcuts) }, search),
      ),
    }))
    .filter((listed) => listed.commands.length > 0);
  const found = groups.flatMap((listed) => listed.commands);
  const [first] = found;

  return (
    <Dialog open onOpenChange={setOpen}>
      {/* Of one height, so the search stays where it is while the list gets shorter. */}
      <DialogContent className="flex h-[85dvh] max-h-[36rem] flex-col overflow-hidden sm:max-w-[36rem]">
        <DialogHeader>
          <DialogTitle>{t("cheatSheet.title")}</DialogTitle>
          <DialogDescription>{t("cheatSheet.description")}</DialogDescription>
        </DialogHeader>
        <Input
          type="search"
          aria-label={t("cheatSheet.search")}
          placeholder={t("cheatSheet.searchPlaceholder")}
          className="shrink-0"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
          }}
        />
        {/* Always there, or a screen reader would not read the first thing it says. */}
        <output className={first ? "sr-only" : "text-sm text-muted-foreground"}>
          {first
            ? search.trim() === ""
              ? ""
              : t("common.results", { count: found.length, first: t(first.labelKey) })
            : t("cheatSheet.empty")}
        </output>
        <section
          aria-label={t("cheatSheet.shortcuts")}
          // A region that scrolls must be reachable by keyboard, to scroll it with the arrow keys.
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex
          tabIndex={0}
          className="-mx-5 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5"
        >
          {groups.map(({ group, commands: listed }) => (
            <table key={group} className="w-full text-sm">
              <caption className="pb-1 text-start text-2xs font-medium text-muted-foreground">
                {t(`commandGroups.${group}`)}
              </caption>
              <thead className="sr-only">
                <tr>
                  <th scope="col">{t("cheatSheet.command")}</th>
                  <th scope="col">{t("cheatSheet.shortcut")}</th>
                </tr>
              </thead>
              <tbody>
                {listed.map((command) => (
                  <tr key={command.id} className="border-t border-border">
                    <th scope="row" className="py-1.5 pe-4 text-start font-normal">
                      {t(command.labelKey)}
                    </th>
                    <td className="py-1.5">
                      <span className="flex flex-wrap justify-end gap-1.5">
                        {command.shortcuts.map((shortcut) => (
                          <Kbd key={shortcut}>{formatShortcut(shortcut)}</Kbd>
                        ))}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
        </section>
        <p className="flex shrink-0 flex-wrap gap-x-1.5 text-xs text-muted-foreground">
          {t("cheatSheet.more")}
          <Link
            to="/settings/$tab"
            params={{ tab: "keyboard" }}
            className="underline underline-offset-3 hover:text-foreground"
            onClick={() => {
              setOpen(false);
            }}
          >
            {t("cheatSheet.keyboardSettings")}
          </Link>
        </p>
      </DialogContent>
    </Dialog>
  );
}
