import type { ParseKeys } from "i18next";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type {
  LogLevel,
  OnStartup,
  ReduceMotion,
  TranscriptView,
  RegionalFormat,
  SettingKey,
  Settings,
} from "@/ipc/bindings";
import { rowDetails } from "@/features/sessions/rowDetail";
import { defaultSettings, zoomRange } from "@/ipc/defaults.gen";
import { cornerRadii } from "@/lib/appearance";
import { currentPlatform } from "@/lib/platform";
import { themeModes } from "@/lib/theme";

import { ChoiceControl, RangeControl, ToggleControl } from "./controls";
import { RegionalPreview } from "./RegionalPreview";
import { RestartNote, RestartToggle } from "./RestartControls";
import { useStartupSettings } from "./startup";
import type { SettingsTab } from "./tabs";
import type { useChangeSetting } from "./useSettings";

/** What a setting's control is given. */
interface ControlProps {
  /** The setting's id, which names its label and description on the page. */
  id: string;
  settings: Settings;
  change: ReturnType<typeof useChangeSetting>;
}

/** The groups Appearance shows its settings in, each under its heading, in this order (#408). */
export const appearanceGroups = ["theme", "text", "motion", "window", "sessions"] as const;

type AppearanceGroup = (typeof appearanceGroups)[number];

/** Where a setting lives: a tab, and in Appearance a group of it. */
type Place =
  | { tab: "appearance"; group: AppearanceGroup }
  | { tab: Exclude<SettingsTab, "appearance">; group?: never };

/**
 * One setting, described once: where it lives, how it is named, how to tell whether it still has
 * its default, and its control. The tabs, the search and the reset button all read this.
 */
export type SettingDefinition = Place & {
  id: string;
  key: SettingKey;
  labelKey: ParseKeys;
  descriptionKey: ParseKeys;
  /** Whether the setting has its default value. */
  isDefault: (settings: Settings) => boolean;
  Control: (props: ControlProps) => ReactNode;
  /** A note across the foot of the setting's row, when it has one to give (#130). */
  Note?: (props: ControlProps) => ReactNode;
};

const same = defaultSettings;

const startupChoices = ["restore", "fresh"] as const satisfies readonly OnStartup[];
const regionChoices = ["system", "english"] as const satisfies readonly RegionalFormat[];
const logLevelChoices = ["error", "warn", "info", "debug"] as const satisfies readonly LogLevel[];
const motionChoices = ["system", "on", "off"] as const satisfies readonly ReduceMotion[];
const transcriptChoices = [
  "normal",
  "thinking",
  "verbose",
] as const satisfies readonly TranscriptView[];

export const settingDefinitions: readonly SettingDefinition[] = [
  {
    id: "startup",
    tab: "general",
    key: "generalOnStartup",
    labelKey: "settings.general.onStartup.label",
    descriptionKey: "settings.general.onStartup.description",
    isDefault: (settings) => settings.general.onStartup === same.general.onStartup,
    Control: function StartupControl({ id, settings, change }) {
      const { t } = useTranslation();
      return (
        <ChoiceControl
          id={id}
          value={settings.general.onStartup}
          options={startupChoices.map((value) => ({
            value,
            label: t(`settings.general.onStartup.${value}`),
          }))}
          onChange={(value) => {
            change.mutate({ generalOnStartup: value });
          }}
        />
      );
    },
  },
  {
    id: "check-for-updates",
    tab: "general",
    key: "generalCheckForUpdates",
    labelKey: "settings.general.checkForUpdates.label",
    descriptionKey: "settings.general.checkForUpdates.description",
    isDefault: (settings) => settings.general.checkForUpdates === same.general.checkForUpdates,
    Control: ({ id, settings, change }) => (
      <ToggleControl
        id={id}
        checked={settings.general.checkForUpdates}
        onChange={(checked) => {
          change.mutate({ generalCheckForUpdates: checked });
        }}
      />
    ),
  },
  {
    id: "regional-format",
    tab: "general",
    key: "generalRegionalFormat",
    labelKey: "settings.general.regionalFormat.label",
    descriptionKey: "settings.general.regionalFormat.description",
    isDefault: (settings) => settings.general.regionalFormat === same.general.regionalFormat,
    Control: function RegionalFormatControl({ id, settings, change }) {
      const { t } = useTranslation();
      return (
        <div className="flex flex-col gap-3">
          <ChoiceControl
            id={id}
            value={settings.general.regionalFormat}
            options={regionChoices.map((value) => ({
              value,
              label: t(`settings.general.regionalFormat.${value}`),
            }))}
            onChange={(value) => {
              change.mutate({ generalRegionalFormat: value });
            }}
          />
          <RegionalPreview />
        </div>
      );
    },
  },
  {
    id: "theme",
    tab: "appearance",
    group: "theme",
    key: "appearanceTheme",
    labelKey: "settings.appearance.theme.label",
    descriptionKey: "settings.appearance.theme.description",
    isDefault: (settings) => settings.appearance.theme === same.appearance.theme,
    Control: function ThemeControl({ id, settings, change }) {
      const { t } = useTranslation();
      return (
        <ChoiceControl
          id={id}
          value={settings.appearance.theme}
          options={themeModes.map((value) => ({
            value,
            label: t(`settings.appearance.theme.${value}`),
          }))}
          onChange={(value) => {
            change.mutate({ appearanceTheme: value });
          }}
        />
      );
    },
  },
  {
    id: "corner-radius",
    tab: "appearance",
    group: "theme",
    key: "appearanceCornerRadius",
    labelKey: "settings.appearance.cornerRadius.label",
    descriptionKey: "settings.appearance.cornerRadius.description",
    isDefault: (settings) => settings.appearance.cornerRadius === same.appearance.cornerRadius,
    Control: function CornerRadiusControl({ id, settings, change }) {
      const { t } = useTranslation();
      return (
        <ChoiceControl
          id={id}
          value={settings.appearance.cornerRadius}
          options={cornerRadii.map((value) => ({
            value,
            label: t(`settings.appearance.cornerRadius.${value}`),
          }))}
          onChange={(value) => {
            change.mutate({ appearanceCornerRadius: value });
          }}
        />
      );
    },
  },
  {
    id: "zoom",
    tab: "appearance",
    group: "text",
    key: "appearanceZoom",
    labelKey: "settings.appearance.zoom.label",
    descriptionKey: "settings.appearance.zoom.description",
    isDefault: (settings) => settings.appearance.zoom === same.appearance.zoom,
    Control: function ZoomControl({ id, settings, change }) {
      const { t } = useTranslation();
      return (
        <RangeControl
          id={id}
          value={settings.appearance.zoom}
          min={zoomRange.min}
          max={zoomRange.max}
          step={5}
          format={(value) => t("settings.appearance.zoom.value", { value })}
          // No preview: the slider is sized and placed by the zoom, so the pointer would mean
          // another value after each one it chose, and the window would jump between sizes (#431).
          onCommit={(value) => change.mutateAsync({ appearanceZoom: value })}
        />
      );
    },
  },
  {
    id: "follow-text-size",
    tab: "appearance",
    group: "text",
    key: "appearanceFollowTextSize",
    labelKey: "settings.appearance.followTextSize.label",
    descriptionKey: "settings.appearance.followTextSize.description",
    isDefault: (settings) => settings.appearance.followTextSize === same.appearance.followTextSize,
    Control: ({ id, settings, change }) => (
      <ToggleControl
        id={id}
        checked={settings.appearance.followTextSize}
        onChange={(checked) => {
          change.mutate({ appearanceFollowTextSize: checked });
        }}
      />
    ),
  },
  {
    id: "code-font-size",
    tab: "appearance",
    group: "text",
    key: "appearanceCodeFontSize",
    labelKey: "settings.appearance.codeFontSize.label",
    descriptionKey: "settings.appearance.codeFontSize.description",
    isDefault: (settings) => settings.appearance.codeFontSize === same.appearance.codeFontSize,
    Control: function CodeFontSizeControl({ id, settings, change }) {
      const { t } = useTranslation();
      return (
        <RangeControl
          id={id}
          value={settings.appearance.codeFontSize}
          min={11}
          max={20}
          step={1}
          format={(value) => t("settings.appearance.codeFontSize.value", { value })}
          onPreview={(value) => {
            change.preview({ appearanceCodeFontSize: value });
          }}
          onCommit={(value) => change.mutateAsync({ appearanceCodeFontSize: value })}
        />
      );
    },
  },
  {
    id: "code-ligatures",
    tab: "appearance",
    group: "text",
    key: "appearanceCodeLigatures",
    labelKey: "settings.appearance.codeLigatures.label",
    descriptionKey: "settings.appearance.codeLigatures.description",
    isDefault: (settings) => settings.appearance.codeLigatures === same.appearance.codeLigatures,
    Control: ({ id, settings, change }) => (
      <ToggleControl
        id={id}
        checked={settings.appearance.codeLigatures}
        onChange={(checked) => {
          change.mutate({ appearanceCodeLigatures: checked });
        }}
      />
    ),
  },
  {
    id: "reduce-motion",
    tab: "appearance",
    group: "motion",
    key: "appearanceReduceMotion",
    labelKey: "settings.appearance.reduceMotion.label",
    descriptionKey: "settings.appearance.reduceMotion.description",
    isDefault: (settings) => settings.appearance.reduceMotion === same.appearance.reduceMotion,
    Control: function ReduceMotionControl({ id, settings, change }) {
      const { t } = useTranslation();
      return (
        <ChoiceControl
          id={id}
          value={settings.appearance.reduceMotion}
          options={motionChoices.map((value) => ({
            value,
            label: t(`settings.appearance.reduceMotion.${value}`),
          }))}
          onChange={(value) => {
            change.mutate({ appearanceReduceMotion: value });
          }}
        />
      );
    },
  },
  {
    id: "smooth-scrolling",
    tab: "appearance",
    group: "motion",
    key: "appearanceSmoothScrolling",
    labelKey: "settings.appearance.smoothScrolling.label",
    get descriptionKey() {
      return currentPlatform() === "linux"
        ? ("settings.appearance.smoothScrolling.liveDescription" as const)
        : ("settings.appearance.smoothScrolling.description" as const);
    },
    isDefault: (settings) =>
      settings.appearance.smoothScrolling === same.appearance.smoothScrolling,
    Control: function SmoothScrollingControl({ id, settings, change }) {
      const { t } = useTranslation();
      const startedWith = useStartupSettings().appearance.smoothScrolling;
      if (currentPlatform() === "linux") {
        return (
          <ToggleControl
            id={id}
            checked={settings.appearance.smoothScrolling}
            onChange={(checked) => {
              change.mutate({ appearanceSmoothScrolling: checked });
            }}
          />
        );
      }
      return (
        <RestartToggle
          id={id}
          checked={settings.appearance.smoothScrolling}
          startedWith={startedWith}
          prompt={t("settings.appearance.smoothScrolling.restartPrompt")}
          onChange={(checked) => change.mutateAsync({ appearanceSmoothScrolling: checked })}
        />
      );
    },
    Note: function SmoothScrollingNote({ settings }) {
      const startedWith = useStartupSettings().appearance.smoothScrolling;
      if (currentPlatform() === "linux") return null;
      return <RestartNote changed={settings.appearance.smoothScrolling !== startedWith} />;
    },
  },
  {
    id: "show-status-bar",
    tab: "appearance",
    group: "window",
    key: "appearanceShowStatusBar",
    labelKey: "settings.appearance.showStatusBar.label",
    descriptionKey: "settings.appearance.showStatusBar.description",
    isDefault: (settings) => settings.appearance.showStatusBar === same.appearance.showStatusBar,
    Control: ({ id, settings, change }) => (
      <ToggleControl
        id={id}
        checked={settings.appearance.showStatusBar}
        onChange={(checked) => {
          change.mutate({ appearanceShowStatusBar: checked });
        }}
      />
    ),
  },
  {
    id: "transcript-view",
    tab: "appearance",
    group: "sessions",
    key: "appearanceTranscriptView",
    labelKey: "settings.appearance.transcriptView.label",
    descriptionKey: "settings.appearance.transcriptView.description",
    isDefault: (settings) => settings.appearance.transcriptView === same.appearance.transcriptView,
    Control: function TranscriptViewControl({ id, settings, change }) {
      const { t } = useTranslation();
      return (
        <ChoiceControl
          id={id}
          value={settings.appearance.transcriptView}
          options={transcriptChoices.map((value) => ({
            value,
            label: t(`transcriptView.${value}`),
          }))}
          onChange={(value) => {
            change.mutate({ appearanceTranscriptView: value });
          }}
        />
      );
    },
  },
  {
    id: "row-detail",
    tab: "appearance",
    group: "sessions",
    key: "appearanceRowDetail",
    labelKey: "settings.appearance.rowDetail.label",
    descriptionKey: "settings.appearance.rowDetail.description",
    isDefault: (settings) => settings.appearance.rowDetail === same.appearance.rowDetail,
    Control: function RowDetailControl({ id, settings, change }) {
      const { t } = useTranslation();
      return (
        <ChoiceControl
          id={id}
          value={settings.appearance.rowDetail}
          options={rowDetails.map((value) => ({ value, label: t(`rowDetail.${value}`) }))}
          onChange={(value) => {
            change.mutate({ appearanceRowDetail: value });
          }}
        />
      );
    },
  },
  {
    id: "log-level",
    tab: "advanced",
    key: "advancedLogLevel",
    labelKey: "settings.advanced.logLevel.label",
    descriptionKey: "settings.advanced.logLevel.description",
    isDefault: (settings) => settings.advanced.logLevel === same.advanced.logLevel,
    Control: function LogLevelControl({ id, settings, change }) {
      const { t } = useTranslation();
      return (
        <ChoiceControl
          id={id}
          value={settings.advanced.logLevel}
          options={logLevelChoices.map((value) => ({
            value,
            label: t(`settings.advanced.logLevel.${value}`),
          }))}
          onChange={(value) => {
            change.mutate({ advancedLogLevel: value });
          }}
        />
      );
    },
  },
  {
    id: "desktop-notifications",
    tab: "notifications",
    key: "notificationsDesktop",
    labelKey: "settings.notifications.desktop.label",
    descriptionKey: "settings.notifications.desktop.description",
    isDefault: (settings) => settings.notifications.desktop === same.notifications.desktop,
    Control: ({ id, settings, change }) => (
      <ToggleControl
        id={id}
        checked={settings.notifications.desktop}
        onChange={(checked) => {
          change.mutate({ notificationsDesktop: checked });
        }}
      />
    ),
  },
  {
    id: "show-usage-limits",
    tab: "agents",
    key: "agentsShowUsageLimits",
    labelKey: "settings.agents.showUsageLimits.label",
    descriptionKey: "settings.agents.showUsageLimits.description",
    isDefault: (settings) => settings.agents.showUsageLimits === same.agents.showUsageLimits,
    Control: ({ id, settings, change }) => (
      <ToggleControl
        id={id}
        checked={settings.agents.showUsageLimits}
        onChange={(checked) => {
          change.mutate({ agentsShowUsageLimits: checked });
        }}
      />
    ),
  },
  {
    id: "allow-bypass-permissions",
    tab: "agents",
    key: "agentsAllowBypassPermissions",
    labelKey: "settings.agents.allowBypassPermissions.label",
    descriptionKey: "settings.agents.allowBypassPermissions.description",
    isDefault: (settings) =>
      settings.agents.allowBypassPermissions === same.agents.allowBypassPermissions,
    Control: ({ id, settings, change }) => (
      <ToggleControl
        id={id}
        checked={settings.agents.allowBypassPermissions}
        onChange={(checked) => {
          change.mutate({ agentsAllowBypassPermissions: checked });
        }}
      />
    ),
  },
  {
    id: "keep-awake",
    tab: "agents",
    key: "agentsKeepAwake",
    labelKey: "settings.agents.keepAwake.label",
    descriptionKey: "settings.agents.keepAwake.description",
    isDefault: (settings) => settings.agents.keepAwake === same.agents.keepAwake,
    Control: function KeepAwakeControl({ id, settings, change }) {
      const { t } = useTranslation();
      return (
        <ChoiceControl
          id={id}
          value={settings.agents.keepAwake}
          options={[
            { value: "off", label: t("settings.agents.keepAwake.off") },
            { value: "computer", label: t("settings.agents.keepAwake.computer") },
            { value: "computerAndScreen", label: t("settings.agents.keepAwake.computerAndScreen") },
          ]}
          onChange={(value) => {
            change.mutate({ agentsKeepAwake: value });
          }}
        />
      );
    },
  },
  {
    id: "developer-mode",
    tab: "advanced",
    key: "advancedDeveloperMode",
    labelKey: "settings.advanced.developerMode.label",
    descriptionKey: "settings.advanced.developerMode.description",
    isDefault: (settings) => settings.advanced.developerMode === same.advanced.developerMode,
    Control: ({ id, settings, change }) => (
      <ToggleControl
        id={id}
        checked={settings.advanced.developerMode}
        onChange={(checked) => {
          change.mutate({ advancedDeveloperMode: checked });
        }}
      />
    ),
  },
  {
    id: "hardware-acceleration",
    tab: "advanced",
    key: "advancedHardwareAcceleration",
    labelKey: "settings.advanced.hardwareAcceleration.label",
    descriptionKey: "settings.advanced.hardwareAcceleration.description",
    isDefault: (settings) =>
      settings.advanced.hardwareAcceleration === same.advanced.hardwareAcceleration,
    Control: function HardwareAccelerationControl({ id, settings, change }) {
      const { t } = useTranslation();
      return (
        <RestartToggle
          id={id}
          checked={settings.advanced.hardwareAcceleration}
          startedWith={useStartupSettings().advanced.hardwareAcceleration}
          prompt={t("settings.advanced.hardwareAcceleration.restartPrompt")}
          onChange={(checked) => change.mutateAsync({ advancedHardwareAcceleration: checked })}
        />
      );
    },
    Note: function HardwareAccelerationNote({ settings }) {
      const startedWith = useStartupSettings().advanced.hardwareAcceleration;
      return <RestartNote changed={settings.advanced.hardwareAcceleration !== startedWith} />;
    },
  },
];
