import { isTauri } from "@tauri-apps/api/core";
import { ArrowLeftIcon, ArrowRightIcon, MenuIcon, SearchIcon } from "lucide-react";
import { type ComponentProps, type MouseEvent, type ReactNode, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { commands, type PagePoint } from "@/ipc/bindings";
import { reportFailure } from "@/lib/errorToasts";
import { currentPlatform, type Platform } from "@/lib/platform";
import { useSnapLayouts } from "@/lib/snapLayouts";
import { cn } from "@/lib/utils";
import { useWindowMaximized, windowControls } from "@/lib/useWindowControls";

import { Kbd } from "@/components/ui/kbd";
import { CommandTooltip } from "@/features/commands/CommandTooltip";
import { useShortcutsOf } from "@/features/commands/CommandsProvider";
import { formatShortcut } from "@/features/commands/shortcuts";

import { Mark } from "./brand/Logo";
import { CloseGlyph, MaximizeGlyph, MinimizeGlyph, RestoreGlyph } from "./WindowIcons";

interface TitleBarProps {
  canGoBack: boolean;
  canGoForward: boolean;
  onBack: () => void;
  onForward: () => void;
  /** Opens the command palette. */
  onSearch: () => void;
  /** Drawn before the window buttons: the layout controls (ADR 0033). */
  controls?: ReactNode;
  /**
   * The frame follows the platform (ADR 0060): Windows' caption, with its window menu and Snap
   * Layouts, or on Linux plain window buttons, as the desktop owns the window's menu and place.
   */
  platform?: Platform;
}

/**
 * Opens Windows' own window menu: with its top left corner at a point of the page, or, with none,
 * where Windows puts it for Alt+Space.
 */
function showSystemMenu(at: PagePoint | null = null) {
  if (!isTauri()) return;
  commands.showSystemMenu(at).catch((error: unknown) => {
    reportFailure("Opening the window menu", error);
  });
}

/** A button in the bar: 32 px high, with Windows-like hover and pressed states. */
export function BarButton({ className, ...props }: ComponentProps<"button">) {
  return (
    <button
      type="button"
      data-fills-bar
      className={cn(
        "grid h-8 place-items-center text-foreground hover:bg-muted active:bg-border disabled:pointer-events-none disabled:opacity-40 aria-disabled:cursor-default aria-disabled:bg-transparent aria-disabled:opacity-40 forced-colors:hover:outline forced-colors:hover:outline-1",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Minimize, Maximize or Close: with the arrow for a pointer (ADR 0037) and its colors at once (ADR
 * 0110), as Windows' own have. Every other control in the bar shows the hand, and fades.
 */
function WindowButton({ className, ...props }: ComponentProps<"button">) {
  return <BarButton className={cn("cursor-default transition-none", className)} {...props} />;
}

/**
 * The window's title bar, drawn by the app: the logo, the window menu, back and forward, the search
 * field that opens the command palette, and the window buttons. Empty space and the logo drag the
 * window, and a double click on them maximizes or restores it, both handled by Tauri's drag region.
 */
export function TitleBar({
  canGoBack,
  canGoForward,
  onBack,
  onForward,
  onSearch,
  controls,
  platform = currentPlatform(),
}: TitleBarProps) {
  const { t } = useTranslation();
  const maximized = useWindowMaximized();
  const maximizeButton = useRef<HTMLButtonElement>(null);
  // Windows' caption: its window menu and Snap Layouts. Linux has neither in a bar the app draws.
  const caption = platform === "windows";
  const maximizeLook = useSnapLayouts(maximizeButton, caption);
  const [paletteShortcut] = useShortcutsOf("palette.open");

  // Alt+Space opens the system menu, as in every Windows app. On Linux the desktop does what it does
  // with it.
  useEffect(() => {
    if (!caption) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.altKey &&
        !event.ctrlKey &&
        !event.shiftKey &&
        !event.metaKey &&
        event.code === "Space"
      ) {
        event.preventDefault();
        showSystemMenu(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [caption]);

  // A right click on the bar's empty space also opens it, at the pointer, as on a bar Windows draws.
  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    if (caption && event.target === event.currentTarget) {
      event.preventDefault();
      showSystemMenu({ x: event.clientX, y: event.clientY });
    }
  };

  return (
    <header
      data-area="titlebar"
      data-tauri-drag-region
      onContextMenu={onContextMenu}
      className="@container flex h-8 shrink-0 items-stretch gap-1 border-b border-border bg-background ps-1 text-foreground select-none"
    >
      {/* Only the logo (ADR 0034): a press on it lands on the bar, as on its empty space. */}
      <div className="pointer-events-none grid w-8 shrink-0 place-items-center">
        <Mark className="size-4" />
      </div>
      {caption ? (
        <BarButton
          aria-label={t("titleBar.menu")}
          aria-haspopup="menu"
          className="w-8"
          onClick={(event) => {
            // Under the button, as a menu button opens its menu.
            const button = event.currentTarget.getBoundingClientRect();
            showSystemMenu({ x: button.left, y: button.bottom });
          }}
        >
          <MenuIcon aria-hidden className="size-5" strokeWidth={1.5} />
        </BarButton>
      ) : null}

      <CommandTooltip command="navigate.back">
        <BarButton
          aria-label={t("titleBar.back")}
          className="w-8"
          disabled={!canGoBack}
          onClick={onBack}
        >
          <ArrowLeftIcon aria-hidden className="size-5" strokeWidth={1.5} />
        </BarButton>
      </CommandTooltip>
      <CommandTooltip command="navigate.forward">
        <BarButton
          aria-label={t("titleBar.forward")}
          className="w-8"
          disabled={!canGoForward}
          onClick={onForward}
        >
          <ArrowRightIcon aria-hidden className="size-5" strokeWidth={1.5} />
        </BarButton>
      </CommandTooltip>

      {/* A quiet strip, not a form field: it opens the command palette (ADR 0032). */}
      <button
        type="button"
        onClick={onSearch}
        className="@container/search mx-auto my-1 flex max-w-md min-w-0 flex-1 items-center gap-2 rounded-md bg-muted px-2.5 text-xs text-muted-foreground hover:bg-border hover:text-foreground forced-colors:border forced-colors:border-[ButtonBorder]"
      >
        <SearchIcon aria-hidden className="size-3.5 shrink-0" strokeWidth={1.5} />
        {/* All of it or none of it: a narrow strip shows only the icon and the shortcut, and keeps
            the words for assistive technology (#128). The narrowest shows only the icon. */}
        <span className="sr-only whitespace-nowrap @min-[15rem]/search:not-sr-only">
          {t("titleBar.search")}
        </span>
        {paletteShortcut ? (
          <Kbd className="ms-auto hidden h-4 border-0 bg-transparent px-0 text-inherit @min-[4rem]/search:inline-flex">
            {formatShortcut(paletteShortcut)}
          </Kbd>
        ) : null}
      </button>

      {/* They step aside when the bar is too narrow for them, so the window buttons (3 × 46 px) stay
          on screen in a small window at a high zoom. Their commands stay in the palette. */}
      {controls ? <div className="hidden @min-[calc(20rem+138px)]:flex">{controls}</div> : null}

      {platform === "linux" ? (
        // Linux: the desktop's usual three buttons, square as the bar's own and quiet as GTK's,
        // with no Snap Layouts and no red Close (ADR 0060).
        <div className="flex">
          <WindowButton
            aria-label={t("titleBar.minimize")}
            className="w-8"
            onClick={() => void windowControls.minimize()}
          >
            <MinimizeGlyph />
          </WindowButton>
          <WindowButton
            aria-label={maximized ? t("titleBar.restore") : t("titleBar.maximize")}
            className="w-8"
            onClick={() => void windowControls.toggleMaximize()}
          >
            {maximized ? <RestoreGlyph /> : <MaximizeGlyph />}
          </WindowButton>
          <WindowButton
            aria-label={t("titleBar.close")}
            className="w-8"
            onClick={() => void windowControls.close()}
          >
            <CloseGlyph />
          </WindowButton>
        </div>
      ) : (
        <div className="flex">
          <WindowButton
            aria-label={t("titleBar.minimize")}
            className="w-[46px]"
            onClick={() => void windowControls.minimize()}
          >
            <MinimizeGlyph />
          </WindowButton>
          {/* Under Rust's Snap Layouts overlay, which takes the pointer and says how to look. */}
          <WindowButton
            ref={maximizeButton}
            data-look={maximizeLook}
            aria-label={maximized ? t("titleBar.restore") : t("titleBar.maximize")}
            className="w-[46px] data-[look=hover]:bg-muted data-[look=pressed]:bg-border forced-colors:data-[look=hover]:outline forced-colors:data-[look=hover]:outline-1"
            onClick={() => void windowControls.toggleMaximize()}
          >
            {maximized ? <RestoreGlyph /> : <MaximizeGlyph />}
          </WindowButton>
          {/* Windows' Close turns red; white on #C42B1C is 5.9:1, the focus outline's white too. */}
          <WindowButton
            aria-label={t("titleBar.close")}
            className="w-[46px] hover:bg-[#c42b1c] hover:text-white hover:[--ring:white] active:bg-[#b32b1c] active:text-white"
            onClick={() => void windowControls.close()}
          >
            <CloseGlyph />
          </WindowButton>
        </div>
      )}
    </header>
  );
}
