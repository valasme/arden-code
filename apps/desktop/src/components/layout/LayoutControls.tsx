import {
  type LucideIcon,
  PanelBottomDashedIcon,
  PanelBottomIcon,
  PanelLeftDashedIcon,
  PanelLeftIcon,
  PanelRightDashedIcon,
  PanelRightIcon,
} from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";

import { CommandTooltip } from "@/features/commands/CommandTooltip";
import { useCommands } from "@/features/commands/CommandsProvider";
import type { CommandId } from "@/features/commands/registry";
import { useSettings } from "@/features/settings/useSettings";
import { useLayoutStore } from "@/state/layout";

import { BarButton } from "../TitleBar";

interface LayoutToggleProps {
  command: CommandId;
  /** The region's name. It stays the same; the pressed state says whether the region is shown. */
  label: string;
  shown: boolean;
  /** The region's panel icon while it is shown, and the same with a dashed divider while hidden. */
  icons: readonly [LucideIcon, LucideIcon];
  /** Why the region can not be shown now. The toggle does nothing while there is a reason. */
  blocked?: string | undefined;
}

function LayoutToggle({
  command,
  label,
  shown,
  icons: [ShownIcon, HiddenIcon],
  blocked,
}: LayoutToggleProps) {
  const { run } = useCommands();
  const reasonId = useId();
  const Icon = shown ? ShownIcon : HiddenIcon;

  return (
    <>
      <CommandTooltip command={command} note={blocked}>
        <BarButton
          aria-label={label}
          aria-pressed={shown}
          // Not disabled: the focus and the pointer still reach it, and it says why.
          {...(blocked === undefined
            ? {}
            : { "aria-disabled": true, "aria-describedby": reasonId })}
          className="w-8"
          onClick={() => run(command)}
        >
          <Icon aria-hidden className="size-5" strokeWidth={1.5} />
        </BarButton>
      </CommandTooltip>
      <span id={reasonId} hidden>
        {blocked}
      </span>
    </>
  );
}

/**
 * Toggles for the regions of the window, as in VS Code (ADR 0033). Each says whether its region is
 * shown, and runs the same command as its shortcut.
 */
export function LayoutControls() {
  const { t } = useTranslation();
  const sidebarOpen = useLayoutStore((state) => state.sidebarOpen);
  const inspectorOpen = useLayoutStore((state) => state.inspectorOpen);
  const sessionOpen = useLayoutStore((state) => state.sessionOpen);
  const { showStatusBar } = useSettings().appearance;

  return (
    <div className="flex">
      <LayoutToggle
        command="sidebar.toggle"
        label={t("titleBar.sidebar")}
        shown={sidebarOpen}
        icons={[PanelLeftIcon, PanelLeftDashedIcon]}
      />
      <LayoutToggle
        command="inspector.toggle"
        label={t("titleBar.inspector")}
        shown={inspectorOpen}
        blocked={sessionOpen ? undefined : t("titleBar.inspectorNeedsSession")}
        icons={[PanelRightIcon, PanelRightDashedIcon]}
      />
      <LayoutToggle
        command="statusBar.toggle"
        label={t("titleBar.statusBar")}
        shown={showStatusBar}
        icons={[PanelBottomIcon, PanelBottomDashedIcon]}
      />
    </div>
  );
}
