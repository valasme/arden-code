import { Outlet, useMatch, useRouterState } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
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
  const { group, row, startingWidths, measure, onLayoutChange, onLayoutChanged } = useSidePanels();
  useFocusUnderInspector();
  const { appearance } = useSettings();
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
            >
              <Sidebar hidden={!sidebarOpen} />
            </ResizablePanel>
            <ResizableHandle aria-label={t("regions.resizeSidebar")} tabStop={sidebarOpen} />
            <ResizablePanel
              id={panelIds.session}
              minSize={`${narrowest.session}px`}
              // Tells of a window that changed size with no side panel open, which changes no layout.
              onResize={measure}
            >
              <div className="relative h-full">
                {/* Under the inspector it stays as it was, scrolled where it was, out of reach. */}
                <div
                  data-area="session"
                  tabIndex={-1}
                  inert={inspectorCovers}
                  className={cn(
                    "@container/session h-full overflow-auto",
                    inspectorCovers && "invisible",
                  )}
                >
                  <Outlet />
                </div>
                {inspectorCovers ? (
                  <div className="absolute inset-0">
                    <Inspector onClose={toggleInspector} />
                  </div>
                ) : null}
              </div>
            </ResizablePanel>
            <ResizableHandle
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
            >
              {inspectorCovers ? null : <Inspector hidden={!inspectorOpen} />}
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
