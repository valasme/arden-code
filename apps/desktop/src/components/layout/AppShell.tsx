import { Outlet, useMatch, useRouterState } from "@tanstack/react-router";
import { AnimatePresence, useIsPresent } from "motion/react";
import * as m from "motion/react-m";
import { type ReactNode, type Ref, useEffect, useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { overFromTheRight } from "@/lib/motion";
import { slides } from "@/lib/slide";
import { useHasChanged } from "@/lib/useHasChanged";
import { cn } from "@/lib/utils";
import { useNavigationHistory } from "@/lib/useNavigationHistory";
import { DeleteSessionDialog } from "@/features/sessions/DeleteSessionDialog";
import { RemoveProjectDialog } from "@/features/sessions/RemoveProjectDialog";
import { RenameSessionDialog } from "@/features/sessions/RenameSessionDialog";
import { SessionFolders } from "@/features/sessions/SessionFolders";
import { BackgroundWorkQuestion } from "@/features/sessions/useBackgroundWorkGate";
import { WaitingNotices } from "@/features/sessions/WaitingNotices";
import { SessionsSync } from "@/features/sessions/SessionsSync";
import { CheatSheet } from "@/features/commands/CheatSheet";
import { ContextMenuHost } from "@/features/contextMenu/ContextMenuHost";
import { CommandPalette } from "@/features/commands/CommandPalette";
import { CommandsProvider } from "@/features/commands/CommandsProvider";
import { useMouseNavigation } from "@/lib/useMouseNavigation";
import { useSettings } from "@/features/settings/useSettings";
import { useOverlayStore } from "@/state/overlays";
import { narrowest, useLayoutStore } from "@/state/layout";
import { isClaudeCodePage } from "@/state/claudeCodePage";
import { isPluginsPage } from "@/state/pluginsPage";
import { isSettingsPage, useSettingsPageStore } from "@/state/settingsPage";

import { TitleBar } from "../TitleBar";
import { Inspector } from "./Inspector";
import { LayoutControls } from "./LayoutControls";
import { Sidebar } from "./Sidebar";
import { StatusBar } from "./StatusBar";
import { panelIds, useFocusUnderInspector, useSidePanels } from "./useSidePanels";

/**
 * Remembers the last page outside Settings, Plugins and the Claude Code page, where Back in their
 * sidebars returns to.
 */
function useReturnFromSettings() {
  const location = useRouterState({ select: (state) => state.location });
  const setReturnTo = useSettingsPageStore((state) => state.setReturnTo);
  useEffect(() => {
    const { pathname } = location;
    if (!isSettingsPage(pathname) && !isPluginsPage(pathname) && !isClaudeCodePage(pathname)) {
      setReturnTo(location.href);
    }
  }, [location, setReturnTo]);
}

/** Tells the layout, before the page is drawn, whether it has an open session (#408). */
function useSessionInLayout() {
  const sessionOpen = useMatch({
    from: "/session/$id",
    shouldThrow: false,
    select: () => true,
  });
  const setSessionOpen = useLayoutStore((state) => state.setSessionOpen);
  useLayoutEffect(() => {
    setSessionOpen(sessionOpen ?? false);
  }, [sessionOpen, setSessionOpen]);
}

/**
 * What a side panel holds, which slides in and out of the window with it (#412). On its way out it
 * is `leaving`, as wide as it was, beside a panel that has no width any more, and out of reach.
 */
function SidePanelSlide({
  ref,
  side,
  leaving,
  children,
}: {
  ref: Ref<HTMLDivElement>;
  side: "left" | "right";
  leaving: number;
  children: ReactNode;
}) {
  return (
    <div className="relative z-1 h-full">
      <div
        ref={ref}
        inert={leaving > 0}
        aria-hidden={leaving > 0 || undefined}
        className={cn(
          "h-full",
          slides,
          leaving > 0 && "absolute inset-y-0",
          leaving > 0 && (side === "left" ? "right-0" : "left-0"),
        )}
        style={leaving > 0 ? { width: leaving } : undefined}
      >
        {children}
      </div>
    </div>
  );
}

/** The inspector over the session view, where it does not fit beside it (#398). */
function InspectorOver({ onClose }: { onClose: () => void }) {
  const present = useIsPresent();
  return (
    <m.div
      {...overFromTheRight}
      inert={!present}
      aria-hidden={!present || undefined}
      className="absolute inset-0"
    >
      <Inspector open={present} onClose={onClose} />
    </m.div>
  );
}

/** The frame around every page: title bar, sidebar, page, inspector and status bar. */
export function AppShell() {
  const { t } = useTranslation();
  useReturnFromSettings();
  useSessionInLayout();
  const navigation = useNavigationHistory();
  useMouseNavigation(navigation);
  const openPalette = useOverlayStore((state) => state.setPaletteOpen);

  const sidebarOpen = useLayoutStore((state) => state.sidebarOpen);
  const inspectorOpen = useLayoutStore((state) => state.inspectorOpen);
  const inspectorCovers = useLayoutStore((state) => state.inspectorCovers);
  const sessionOpen = useLayoutStore((state) => state.sessionOpen);
  const toggleInspector = useLayoutStore((state) => state.toggleInspector);
  const {
    group,
    row,
    startingWidths,
    measure,
    onLayoutChange,
    onLayoutChanged,
    sessionSlide,
    sidebarSlide,
    inspectorSlide,
    sidebarHandle,
    inspectorHandle,
    drawn,
  } = useSidePanels();
  useFocusUnderInspector();
  const { appearance } = useSettings();
  // The first page is there with the window; the ones after it come in (motion.css).
  const navigated = useHasChanged(useRouterState({ select: (state) => state.location.pathname }));
  // The panels' sizes when the window opens, kept from then on. A panel whose default size changes
  // registers with its group again, and the group's first report of its size, from before the
  // change, would undo the toggle that changed it.
  const [defaultSizes] = useState(() => ({
    sidebar: sidebarOpen ? `${startingWidths.sidebarWidth}px` : "0px",
    inspector: inspectorOpen ? `${startingWidths.inspectorWidth}px` : "0px",
  }));
  const { showStatusBar } = appearance;

  return (
    <CommandsProvider>
      {/* The window, whatever the page around it: the regions inside scroll, never the page. */}
      <div className="flex h-dvh flex-col bg-background text-foreground">
        <TitleBar
          {...navigation}
          controls={<LayoutControls />}
          onSearch={() => {
            openPalette(true);
          }}
        />
        <div ref={row} className="min-h-0 flex-1">
          <ResizablePanelGroup
            orientation="horizontal"
            groupRef={group}
            // What slides is cut off at the window's edge. Clipped, not hidden: the browser would scroll
            // to what gets the focus on its way in.
            style={{ overflow: "clip" }}
            onLayoutChange={onLayoutChange}
            onLayoutChanged={onLayoutChanged}
          >
            <ResizablePanel
              id={panelIds.sidebar}
              defaultSize={defaultSizes.sidebar}
              minSize={`${narrowest.sidebar}px`}
              maxSize="480px"
              collapsible
              collapsedSize="0px"
              groupResizeBehavior="preserve-pixel-size"
              style={{ overflow: "visible" }}
            >
              <SidePanelSlide ref={sidebarSlide} side="left" leaving={drawn.sidebar.leaving}>
                <Sidebar hidden={drawn.sidebar.hidden} />
              </SidePanelSlide>
            </ResizablePanel>
            <ResizableHandle
              handleRef={sidebarHandle}
              className={slides}
              aria-label={t("regions.resizeSidebar")}
              tabStop={sidebarOpen}
            />
            <ResizablePanel
              id={panelIds.session}
              minSize={`${narrowest.session}px`}
              // Tells of a window that changed size with no side panel open, which changes no layout.
              onResize={measure}
              style={{ overflow: "visible" }}
            >
              <div ref={sessionSlide} className={cn("relative h-full", slides)}>
                {/* Under the inspector it stays as it was, scrolled where it was, out of reach. */}
                <div
                  data-area="session"
                  data-navigated={navigated || undefined}
                  tabIndex={-1}
                  inert={inspectorCovers}
                  aria-hidden={inspectorCovers || undefined}
                  className={cn(
                    "isolate @container/session h-full overflow-auto",
                    // Drawn until what comes over it is there.
                    inspectorCovers &&
                      "invisible transition-[visibility] duration-(--motion-travel-duration) ease-travel",
                  )}
                >
                  <Outlet />
                </div>
                {/* With its session it goes at once: only the person's own closing slides it out. */}
                {sessionOpen ? (
                  <AnimatePresence initial={false}>
                    {inspectorCovers ? <InspectorOver onClose={toggleInspector} /> : null}
                  </AnimatePresence>
                ) : null}
              </div>
            </ResizablePanel>
            <ResizableHandle
              handleRef={inspectorHandle}
              className={slides}
              aria-label={t("regions.resizeInspector")}
              tabStop={inspectorOpen && !inspectorCovers}
              disabled={!sessionOpen}
            />
            <ResizablePanel
              id={panelIds.inspector}
              defaultSize={defaultSizes.inspector}
              minSize={`${narrowest.inspector}px`}
              maxSize="50%"
              collapsible
              collapsedSize="0px"
              groupResizeBehavior="preserve-pixel-size"
              style={{ overflow: "visible" }}
            >
              <SidePanelSlide ref={inspectorSlide} side="right" leaving={drawn.inspector.leaving}>
                {inspectorCovers ? null : (
                  <Inspector open={inspectorOpen} hidden={drawn.inspector.hidden} />
                )}
              </SidePanelSlide>
            </ResizablePanel>
          </ResizablePanelGroup>
        </div>
        {showStatusBar ? <StatusBar /> : null}
        <CommandPalette />
        <CheatSheet />
        <RenameSessionDialog />
        <DeleteSessionDialog />
        <RemoveProjectDialog />
        <SessionFolders />
        <BackgroundWorkQuestion />
        <WaitingNotices />
        <ContextMenuHost />
        <SessionsSync />
      </div>
    </CommandsProvider>
  );
}
