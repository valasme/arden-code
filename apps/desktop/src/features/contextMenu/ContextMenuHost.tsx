import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { toast } from "sonner";

import {
  ContextMenu,
  ContextMenuContent,
  type ContextMenuHandle,
  opensContextMenu,
} from "@/components/ui/context-menu";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useSessionDialogsStore } from "@/state/sessionDialogs";
import { ProjectMenuItems } from "@/features/sessions/ProjectActions";
import { SessionMenuItems } from "@/features/sessions/SessionMenu";
import { findSession } from "@/features/sessions/sessionList";
import { useSessionActions } from "@/features/sessions/useSessionActions";
import { useSettings } from "@/features/settings/useSettings";
import { noSessions, sessionListQuery } from "@/ipc/queries";
import { logger } from "@/lib/logger";

import { readClipboard, writeClipboard } from "@/lib/clipboard";
import {
  editAt,
  menuStateOf,
  menuTargetOf,
  placeOf,
  selectedTextIn,
  type EditPlace,
  type MenuState,
  type MenuTarget,
} from "./targets";

type Action = "cut" | "copy" | "paste" | "selectAll";

interface OpenMenu {
  target: MenuTarget;
  /** The text that was selected when the menu opened: choosing an item can clear the selection. */
  text: string;
  /** Where Cut and Paste edit, whatever has the focus when the clipboard answers (#318). */
  place: EditPlace;
  state: MenuState;
  /** Opened from the keyboard, so the first item is highlighted like in a menu of Windows. */
  viaKeyboard: boolean;
}

function menuFor(target: MenuTarget, viaKeyboard: boolean): OpenMenu {
  return {
    target,
    text: selectedTextIn(target),
    place: placeOf(target),
    state: menuStateOf(target),
    viaKeyboard,
  };
}

/** The clipboard did not do what it was asked: `words` say so to the person. */
class ClipboardFailed extends Error {
  constructor(
    readonly words: string,
    cause: unknown,
  ) {
    super(String(cause));
  }
}

async function written(text: string, t: TFunction) {
  try {
    await writeClipboard(text);
  } catch (error) {
    throw new ClipboardFailed(t("contextMenu.failed.write"), error);
  }
}

async function read(t: TFunction) {
  try {
    return await readClipboard();
  } catch (error) {
    throw new ClipboardFailed(t("contextMenu.failed.read"), error);
  }
}

/**
 * Runs one of the menu's actions on its target. Cut and Paste edit the field the menu was opened
 * on, at the selection it had then; when that text changed while the clipboard answered, they say
 * so and change nothing (#318).
 */
async function run(action: Action, { target, text, place }: OpenMenu, t: TFunction) {
  switch (action) {
    case "copy": {
      await written(text, t);
      break;
    }
    case "cut": {
      await written(text, t);
      if (!editAt(place, () => document.execCommand("delete"))) {
        toast.error(t("contextMenu.failed.notCut"));
      }
      break;
    }
    case "paste": {
      const pasted = await read(t);
      if (!editAt(place, () => document.execCommand("insertText", false, pasted))) {
        toast.error(t("contextMenu.failed.notPasted"));
      }
      break;
    }
    case "selectAll": {
      if (target.kind === "field") target.element.select();
      else document.execCommand("selectAll");
      break;
    }
  }
}

const isInsideMenu = (target: EventTarget | null) =>
  target instanceof Element && target.closest('[role="menu"]') !== null;

/** What a menu offers, for what it is about. */
function Items({ menu }: { menu: OpenMenu }) {
  const { t } = useTranslation();
  const askToRemove = useSessionDialogsStore((state) => state.askToRemove);
  const runSessionAction = useSessionActions();
  const { data: sessionList = noSessions } = useQuery(sessionListQuery);
  const { target, state } = menu;

  if (target.kind === "project") {
    return (
      <ProjectMenuItems
        onRemove={() => {
          askToRemove(target.projectId);
        }}
      />
    );
  }
  if (target.kind === "session") {
    return (
      <SessionMenuItems
        session={findSession(sessionList, target.sessionId)}
        onChoose={(action) => {
          runSessionAction(action, target.sessionId, true);
        }}
      />
    );
  }

  const edits: { action: Action; words: string; shown: boolean; can: boolean }[] = [
    {
      action: "cut",
      words: t("contextMenu.cut"),
      shown: target.kind !== "selection" && state.canSelect,
      can: state.cut,
    },
    { action: "copy", words: t("contextMenu.copy"), shown: state.canSelect, can: state.copy },
    {
      action: "paste",
      words: t("contextMenu.paste"),
      shown: target.kind !== "selection",
      can: state.paste,
    },
    {
      action: "selectAll",
      words: t("contextMenu.selectAll"),
      shown: target.kind !== "selection",
      can: true,
    },
  ];
  return edits
    .filter(({ shown }) => shown)
    .map(({ action, words, can }) => (
      <DropdownMenuItem
        key={action}
        disabled={!can}
        onChoose={() => {
          run(action, menu, t).catch((error: unknown) => {
            logger.error("contextMenu", `${action} failed: ${String(error)}`);
            // The person is told, without anything in their way (F-454).
            if (error instanceof ClipboardFailed) toast.error(error.words);
          });
        }}
      >
        {words}
      </DropdownMenuItem>
    ));
}

/**
 * The app's own context menus, opened with a right click, Shift+F10 or the Menu key: cut, copy,
 * paste and select all in text fields, copy for selected text, a session's own menu on its row
 * in the sidebar (ADR 0036), and a folder project's own menu on its name (#72). Draws the menu; put it once in the window.
 * An element given its own menu with `useOwnMenu`, such as a message, opens that one instead (#237).
 *
 * In a release build the browser's own menu never shows: where this has nothing to offer, the
 * right click does nothing.
 */
export function ContextMenuHost() {
  // The last menu opened. It stays while the menu fades out, so that it keeps its words.
  const [menu, setMenu] = useState<OpenMenu | undefined>(undefined);
  const contextMenu = useRef<ContextMenuHandle>(null);
  // In developer mode the browser's own menu (with Inspect) stays available.
  const { developerMode } = useSettings().advanced;
  const developing = useRef(developerMode);
  useEffect(() => {
    developing.current = developerMode;
  }, [developerMode]);

  useEffect(() => {
    const open = (target: MenuTarget, x: number, y: number, viaKeyboard: boolean) => {
      if (target.kind === "own") {
        target.open(viaKeyboard);
        return;
      }
      setMenu(menuFor(target, viaKeyboard));
      contextMenu.current?.openAt({ x, y });
    };

    const onContextMenu = (event: MouseEvent) => {
      if (opensContextMenu(event)) return;
      if (isInsideMenu(event.target)) {
        event.preventDefault();
        return;
      }
      const target = menuTargetOf(event.target);
      // The browser's own menu has "Inspect", which developers want.
      if (!target && (!import.meta.env.PROD || developing.current)) return;
      event.preventDefault();
      if (target) open(target, event.clientX, event.clientY, false);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      const isMenuKey = event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
      if (!isMenuKey || event.ctrlKey || event.altKey || isInsideMenu(event.target)) return;
      event.preventDefault();
      const focused = document.activeElement;
      const target = menuTargetOf(focused);
      if (!target || !(focused instanceof HTMLElement)) return;
      const box = focused.getBoundingClientRect();
      open(target, box.left + 8, box.bottom, true);
    };

    document.addEventListener("contextmenu", onContextMenu, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("contextmenu", onContextMenu, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);

  return (
    <ContextMenu ref={contextMenu}>
      {menu ? (
        <ContextMenuContent
          onFirstItem={menu.viaKeyboard}
          className={
            menu.target.kind === "session" || menu.target.kind === "project"
              ? "min-w-48"
              : undefined
          }
        >
          <Items menu={menu} />
        </ContextMenuContent>
      ) : null}
    </ContextMenu>
  );
}
