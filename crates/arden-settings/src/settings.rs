//! The settings and their defaults.

use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::shortcuts::{self, MAX_SHORTCUTS_PER_COMMAND, ShortcutProblem};

/// The version of the settings file this build of Arden Code writes. Whenever the file's shape
/// changes, raise it and add a migration in [`crate::migrate`], with a test.
pub const CURRENT_VERSION: u32 = 3;

/// Zoom, as a percentage.
pub const ZOOM_RANGE: (u16, u16) = (80, 200);
/// The size of code text, in pixels.
pub const CODE_FONT_SIZE_RANGE: (u8, u8) = (11, 20);
/// How wide the sidebar may be, in pixels.
pub const SIDEBAR_WIDTH_RANGE: (u16, u16) = (180, 480);
/// How wide the inspector may be, in pixels. The window keeps it to half its own width; this is half
/// of a very wide one.
pub const INSPECTOR_WIDTH_RANGE: (u16, u16) = (240, 4096);

/// Which color scheme the window uses.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, JsonSchema, Type)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    /// Follow the system's light or dark setting.
    #[default]
    System,
    Light,
    Dark,
    /// Dark on pure black surfaces, for OLED screens. Following the system never picks it.
    Black,
}

/// How round corners are.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, JsonSchema, Type)]
#[serde(rename_all = "lowercase")]
pub enum CornerRadius {
    /// Square corners. What is a circle by its meaning, such as a radio button, stays one.
    None,
    Small,
    #[default]
    Default,
    Large,
}

/// What the app does when it starts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, JsonSchema, Type)]
#[serde(rename_all = "lowercase")]
pub enum OnStartup {
    /// Open the session that was open last time.
    #[default]
    Restore,
    /// Start with no session open.
    Fresh,
}

/// Which regional format dates and numbers are written in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, JsonSchema, Type)]
#[serde(rename_all = "lowercase")]
pub enum RegionalFormat {
    /// The format chosen in the system, even when it differs from the language of the interface.
    #[default]
    System,
    /// English (US), whatever the system says.
    English,
}

/// Reads `windows` too, the name version 1 gave the system's format. Written by hand because the
/// bindings cannot describe a `serde(alias)`.
impl<'de> Deserialize<'de> for RegionalFormat {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let name = String::deserialize(deserializer)?;
        match name.as_str() {
            "system" | "windows" => Ok(Self::System),
            "english" => Ok(Self::English),
            _ => Err(serde::de::Error::unknown_variant(
                &name,
                &["system", "english"],
            )),
        }
    }
}

/// Whether animations play.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, JsonSchema, Type)]
#[serde(rename_all = "lowercase")]
pub enum ReduceMotion {
    /// Follow the system's setting for fewer animations: "Show animations" on Windows, "Reduce
    /// animation" or its like on Linux, as the web engine reports it.
    #[default]
    System,
    /// Always reduce motion.
    On,
    /// Never reduce motion.
    Off,
}

/// How much of a reply a session shows (ADR 0051).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, JsonSchema, Type)]
#[serde(rename_all = "lowercase")]
pub enum TranscriptView {
    /// The reply, with thinking and each tool call's output folded away.
    #[default]
    Normal,
    /// The same, with the agent's thinking open.
    Thinking,
    /// Everything: thinking, and each tool call's input and output in full.
    Verbose,
}

/// How much a session's row in the sidebar shows (#239).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, JsonSchema, Type)]
#[serde(rename_all = "lowercase")]
pub enum RowDetail {
    /// Its title, and whether a reply is running or waits for an answer.
    #[default]
    Title,
    /// The same, with its agent's icon.
    Status,
    /// The same, with its model, when it was last used and how many turns it has under them.
    Details,
}

/// What is kept awake while an agent works (#423, ADR 0111).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, JsonSchema, Type)]
#[serde(rename_all = "camelCase")]
pub enum KeepAwake {
    /// Nothing: the computer sleeps when its own settings say so.
    #[default]
    Off,
    /// The computer doesn't go to sleep by itself. Its screen may still turn off.
    Computer,
    /// Neither the computer goes to sleep nor its screen turns off by itself.
    ComputerAndScreen,
}

/// How the app behaves in general.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema, Type)]
#[serde(rename_all = "camelCase")]
pub struct General {
    /// Restore the last session, or start fresh.
    pub on_startup: OnStartup,
    /// Look for a new version now and then, without asking.
    pub check_for_updates: bool,
    /// How dates and numbers are written.
    pub regional_format: RegionalFormat,
}

impl Default for General {
    fn default() -> Self {
        Self {
            on_startup: OnStartup::default(),
            check_for_updates: true,
            regional_format: RegionalFormat::default(),
        }
    }
}

/// How the app looks.
// Each switch is a setting of its own that the person turns on or off, not a state to fold into an
// enum.
#[allow(clippy::struct_excessive_bools)]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema, Type)]
#[serde(rename_all = "camelCase")]
pub struct Appearance {
    /// Light, dark, or follow the system.
    pub theme: Theme,
    /// How round corners are.
    pub corner_radius: CornerRadius,
    /// How large everything is, from 80 to 200 percent.
    pub zoom: u16,
    /// Make the app larger or smaller with the system's text size setting, on top of the zoom.
    pub follow_text_size: bool,
    /// The size of code text, from 11 to 20 pixels.
    pub code_font_size: u8,
    /// Join characters such as `=>` into one symbol in code.
    pub code_ligatures: bool,
    /// Play fewer animations.
    pub reduce_motion: ReduceMotion,
    /// Animate scrolling with the wheel and the keyboard. The web engine reads it when it starts.
    pub smooth_scrolling: bool,
    /// Show the bar along the bottom of the window.
    pub show_status_bar: bool,
    /// How much of a reply a session shows, until the session is given its own view (ADR 0051).
    pub transcript_view: TranscriptView,
    /// How much a session's row in the sidebar shows.
    pub row_detail: RowDetail,
}

impl Default for Appearance {
    fn default() -> Self {
        Self {
            theme: Theme::default(),
            corner_radius: CornerRadius::default(),
            zoom: 100,
            follow_text_size: true,
            code_font_size: 13,
            code_ligatures: false,
            reduce_motion: ReduceMotion::default(),
            smooth_scrolling: true,
            show_status_bar: true,
            transcript_view: TranscriptView::default(),
            row_detail: RowDetail::default(),
        }
    }
}

/// Whether Arden Code may show desktop notifications.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema, Type)]
#[serde(rename_all = "camelCase")]
pub struct Notifications {
    /// Show notifications, such as when an agent needs the person. With this off, nothing is shown.
    pub desktop: bool,
}

impl Default for Notifications {
    fn default() -> Self {
        Self { desktop: true }
    }
}

/// How Arden Code works with the agents.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema, Type)]
#[serde(rename_all = "camelCase")]
pub struct Agents {
    /// Ask Claude Code for the 5-hour and weekly usage limits, and show them (ADR 0043). With this
    /// off, Arden Code neither asks nor shows.
    pub show_usage_limits: bool,
    /// Let a Claude session be put in Bypass permissions, where it runs every action without
    /// asking (ADR 0044). Off, the mode cannot be chosen, and Claude Code is not started so that it
    /// can be.
    pub allow_bypass_permissions: bool,
    /// What is kept awake while an agent works (ADR 0111).
    pub keep_awake: KeepAwake,
}

impl Default for Agents {
    fn default() -> Self {
        Self {
            show_usage_limits: true,
            allow_bypass_permissions: false,
            keep_awake: KeepAwake::default(),
        }
    }
}

/// How wide the side panels were left.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema, Type)]
#[serde(rename_all = "camelCase")]
pub struct Layout {
    /// The sidebar's width in pixels.
    pub sidebar_width: u16,
    /// The inspector's width in pixels.
    pub inspector_width: u16,
}

impl Default for Layout {
    fn default() -> Self {
        Self {
            sidebar_width: 260,
            inspector_width: 320,
        }
    }
}

/// How much the log files record.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, JsonSchema, Type)]
#[serde(rename_all = "lowercase")]
pub enum LogLevel {
    /// Only what went wrong.
    Error,
    /// What went wrong, and what looks wrong.
    Warn,
    /// The above, and what the app does (the default).
    #[default]
    Info,
    /// Everything, for finding a bug. Files grow faster.
    Debug,
}

/// Settings for people who want to look under the hood.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema, Type)]
#[serde(rename_all = "camelCase")]
pub struct Advanced {
    /// How much the log files record.
    pub log_level: LogLevel,
    /// Turns on the web engine's developer tools (F12).
    pub developer_mode: bool,
    /// Let the graphics card draw the window. Turning it off works around graphics problems and
    /// needs a restart.
    pub hardware_acceleration: bool,
}

impl Default for Advanced {
    fn default() -> Self {
        Self {
            log_level: LogLevel::default(),
            developer_mode: false,
            hardware_acceleration: true,
        }
    }
}

/// The shortcuts a person changed. A command that is not here has its default shortcuts.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema, Type)]
#[serde(rename_all = "camelCase")]
pub struct Keyboard {
    /// For each command that was changed, its shortcuts, written like `Ctrl+Shift+P`. An empty
    /// list means the command has no shortcut.
    pub shortcuts: BTreeMap<String, Vec<String>>,
}

/// Whether text is a command id such as `palette.open`.
fn is_command_id(text: &str) -> bool {
    text.len() <= 40
        && text
            .chars()
            .next()
            .is_some_and(|first| first.is_ascii_alphabetic())
        && text
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '.')
}

/// Why a change to the shortcuts was not made. Nothing changed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShortcutRefused {
    /// There is no such command.
    NotACommand,
    /// The text is not a shortcut.
    NotAShortcut,
    /// The shortcut cannot be used.
    Problem(ShortcutProblem),
    /// Another command has the shortcut.
    Taken { command: String },
    /// The command has as many shortcuts as it can.
    TooMany,
    /// The command does not have the shortcut to replace or remove.
    NotFound,
}

impl ShortcutRefused {
    /// What went wrong, for the logs and Copy details.
    #[must_use]
    pub fn describe(&self) -> String {
        match self {
            Self::NotACommand => "there is no such command".to_owned(),
            Self::NotAShortcut => "that is not a shortcut".to_owned(),
            Self::Problem(problem) => format!("the shortcut cannot be used: {problem:?}"),
            Self::Taken { command } => format!("{command} has the shortcut"),
            Self::TooMany => format!("a command has at most {MAX_SHORTCUTS_PER_COMMAND} shortcuts"),
            Self::NotFound => "the command does not have that shortcut".to_owned(),
        }
    }
}

/// Every setting, as stored in `settings.json`. Keys this version does not know are ignored. The
/// store fills in anything missing from a file with its default before reading it into this type.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, JsonSchema, Type)]
pub struct Settings {
    /// The version of this file's layout. Written by the app; do not change it by hand.
    pub version: u32,
    pub general: General,
    pub appearance: Appearance,
    pub layout: Layout,
    pub notifications: Notifications,
    pub agents: Agents,
    pub keyboard: Keyboard,
    pub advanced: Advanced,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            version: CURRENT_VERSION,
            general: General::default(),
            appearance: Appearance::default(),
            layout: Layout::default(),
            notifications: Notifications::default(),
            agents: Agents::default(),
            keyboard: Keyboard::default(),
            advanced: Advanced::default(),
        }
    }
}

/// One change to one setting. The UI sends these, so each setting keeps its own type.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SettingChange {
    GeneralOnStartup(OnStartup),
    GeneralCheckForUpdates(bool),
    GeneralRegionalFormat(RegionalFormat),
    AppearanceTheme(Theme),
    AppearanceCornerRadius(CornerRadius),
    AppearanceZoom(u16),
    AppearanceFollowTextSize(bool),
    AppearanceCodeFontSize(u8),
    AppearanceCodeLigatures(bool),
    AppearanceReduceMotion(ReduceMotion),
    AppearanceSmoothScrolling(bool),
    AppearanceShowStatusBar(bool),
    AppearanceTranscriptView(TranscriptView),
    AppearanceRowDetail(RowDetail),
    LayoutSidebarWidth(u16),
    LayoutInspectorWidth(u16),
    NotificationsDesktop(bool),
    AgentsShowUsageLimits(bool),
    AgentsAllowBypassPermissions(bool),
    AgentsKeepAwake(KeepAwake),
    AdvancedLogLevel(LogLevel),
    AdvancedDeveloperMode(bool),
    AdvancedHardwareAcceleration(bool),
}

/// One setting, named so that it can be reset without saying its value.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SettingKey {
    GeneralOnStartup,
    GeneralCheckForUpdates,
    GeneralRegionalFormat,
    AppearanceTheme,
    AppearanceCornerRadius,
    AppearanceZoom,
    AppearanceFollowTextSize,
    AppearanceCodeFontSize,
    AppearanceCodeLigatures,
    AppearanceReduceMotion,
    AppearanceSmoothScrolling,
    AppearanceShowStatusBar,
    AppearanceTranscriptView,
    AppearanceRowDetail,
    LayoutSidebarWidth,
    LayoutInspectorWidth,
    NotificationsDesktop,
    AgentsShowUsageLimits,
    AgentsAllowBypassPermissions,
    AgentsKeepAwake,
    AdvancedLogLevel,
    AdvancedDeveloperMode,
    AdvancedHardwareAcceleration,
}

impl SettingKey {
    /// Every setting.
    pub const ALL: [Self; 23] = [
        Self::GeneralOnStartup,
        Self::GeneralCheckForUpdates,
        Self::GeneralRegionalFormat,
        Self::AppearanceTheme,
        Self::AppearanceCornerRadius,
        Self::AppearanceZoom,
        Self::AppearanceFollowTextSize,
        Self::AppearanceCodeFontSize,
        Self::AppearanceCodeLigatures,
        Self::AppearanceReduceMotion,
        Self::AppearanceSmoothScrolling,
        Self::AppearanceShowStatusBar,
        Self::AppearanceTranscriptView,
        Self::AppearanceRowDetail,
        Self::LayoutSidebarWidth,
        Self::LayoutInspectorWidth,
        Self::NotificationsDesktop,
        Self::AgentsShowUsageLimits,
        Self::AgentsAllowBypassPermissions,
        Self::AgentsKeepAwake,
        Self::AdvancedLogLevel,
        Self::AdvancedDeveloperMode,
        Self::AdvancedHardwareAcceleration,
    ];
}

impl Settings {
    /// Applies a change to this value. Numbers are kept inside their limits. Saving is up to the
    /// caller.
    pub fn apply(&mut self, change: SettingChange) {
        match change {
            SettingChange::GeneralOnStartup(value) => self.general.on_startup = value,
            SettingChange::GeneralCheckForUpdates(value) => self.general.check_for_updates = value,
            SettingChange::GeneralRegionalFormat(value) => self.general.regional_format = value,
            SettingChange::AppearanceTheme(value) => self.appearance.theme = value,
            SettingChange::AppearanceCornerRadius(value) => self.appearance.corner_radius = value,
            SettingChange::AppearanceZoom(value) => self.appearance.zoom = value,
            SettingChange::AppearanceFollowTextSize(value) => {
                self.appearance.follow_text_size = value;
            }
            SettingChange::AppearanceCodeFontSize(value) => self.appearance.code_font_size = value,
            SettingChange::AppearanceCodeLigatures(value) => self.appearance.code_ligatures = value,
            SettingChange::AppearanceReduceMotion(value) => self.appearance.reduce_motion = value,
            SettingChange::AppearanceSmoothScrolling(value) => {
                self.appearance.smooth_scrolling = value;
            }
            SettingChange::AppearanceTranscriptView(value) => {
                self.appearance.transcript_view = value;
            }
            SettingChange::AppearanceRowDetail(value) => self.appearance.row_detail = value,
            SettingChange::AppearanceShowStatusBar(value) => {
                self.appearance.show_status_bar = value;
            }
            SettingChange::LayoutSidebarWidth(value) => self.layout.sidebar_width = value,
            SettingChange::LayoutInspectorWidth(value) => self.layout.inspector_width = value,
            SettingChange::NotificationsDesktop(value) => self.notifications.desktop = value,
            SettingChange::AgentsShowUsageLimits(value) => self.agents.show_usage_limits = value,
            SettingChange::AgentsAllowBypassPermissions(value) => {
                self.agents.allow_bypass_permissions = value;
            }
            SettingChange::AgentsKeepAwake(value) => self.agents.keep_awake = value,
            SettingChange::AdvancedLogLevel(value) => self.advanced.log_level = value,
            SettingChange::AdvancedDeveloperMode(value) => self.advanced.developer_mode = value,
            SettingChange::AdvancedHardwareAcceleration(value) => {
                self.advanced.hardware_acceleration = value;
            }
        }
        self.clamp();
    }

    /// The shortcuts a command has now: the ones a person set, which may be none, or its defaults.
    #[must_use]
    pub fn shortcuts_of(&self, command: &str) -> Vec<String> {
        self.keyboard
            .shortcuts
            .get(command)
            .cloned()
            .unwrap_or_else(|| {
                shortcuts::defaults_of(command)
                    .unwrap_or_default()
                    .iter()
                    .map(|&shortcut| shortcut.to_owned())
                    .collect()
            })
    }

    /// The command other than `except` that has a shortcut now, if any.
    fn holder_of(&self, shortcut: &str, except: &str) -> Option<&'static str> {
        shortcuts::DEFAULT_SHORTCUTS
            .iter()
            .map(|(command, _)| *command)
            .filter(|command| *command != except)
            .find(|command| {
                self.shortcuts_of(command)
                    .iter()
                    .any(|held| shortcuts::same(held, shortcut))
            })
    }

    /// Gives a command a shortcut, in place of `replacing` or after its others, in one change. When
    /// another command has the shortcut, it is taken from it with `take`, and refused without.
    ///
    /// # Errors
    ///
    /// Why the shortcut was refused. Nothing changed then.
    pub fn assign_shortcut(
        &mut self,
        command: &str,
        replacing: Option<&str>,
        shortcut: &str,
        take: bool,
    ) -> Result<(), ShortcutRefused> {
        if shortcuts::defaults_of(command).is_none() {
            return Err(ShortcutRefused::NotACommand);
        }
        let shortcut = shortcuts::canonical(shortcut).ok_or(ShortcutRefused::NotAShortcut)?;
        if !shortcuts::allowed_for(command, &shortcut) {
            let problem = shortcuts::problem(&shortcut).ok_or(ShortcutRefused::NotAShortcut)?;
            return Err(ShortcutRefused::Problem(problem));
        }
        let mut own = self.shortcuts_of(command);
        if own.iter().any(|held| shortcuts::same(held, &shortcut)) {
            return Ok(());
        }
        match replacing {
            Some(replacing) => {
                let slot = own
                    .iter()
                    .position(|held| shortcuts::same(held, replacing))
                    .ok_or(ShortcutRefused::NotFound)?;
                own[slot].clone_from(&shortcut);
            }
            None if own.len() >= MAX_SHORTCUTS_PER_COMMAND => return Err(ShortcutRefused::TooMany),
            None => own.push(shortcut.clone()),
        }
        let mut next = self.clone();
        if let Some(other) = self.holder_of(&shortcut, command) {
            if !take {
                return Err(ShortcutRefused::Taken {
                    command: other.to_owned(),
                });
            }
            next.drop_from(other, &shortcut);
        }
        next.keyboard.shortcuts.insert(command.to_owned(), own);
        *self = next;
        Ok(())
    }

    /// Takes a shortcut away from a command. A command can be left with none.
    ///
    /// # Errors
    ///
    /// Why nothing was removed.
    pub fn remove_shortcut(
        &mut self,
        command: &str,
        shortcut: &str,
    ) -> Result<(), ShortcutRefused> {
        if shortcuts::defaults_of(command).is_none() {
            return Err(ShortcutRefused::NotACommand);
        }
        if !self
            .shortcuts_of(command)
            .iter()
            .any(|held| shortcuts::same(held, shortcut))
        {
            return Err(ShortcutRefused::NotFound);
        }
        self.drop_from(command, shortcut);
        Ok(())
    }

    /// Takes a shortcut from a command's own list, which it then has even when that is its defaults.
    fn drop_from(&mut self, command: &str, shortcut: &str) {
        let kept = self
            .shortcuts_of(command)
            .into_iter()
            .filter(|held| !shortcuts::same(held, shortcut))
            .collect();
        self.keyboard.shortcuts.insert(command.to_owned(), kept);
    }

    /// Gives one command its default shortcuts again, or every command when `command` is `None`.
    /// When another command has one of those defaults now, it is taken from it with `take`, and the
    /// reset is refused without.
    ///
    /// # Errors
    ///
    /// Why the reset was refused. Nothing changed then.
    pub fn reset_shortcuts(
        &mut self,
        command: Option<&str>,
        take: bool,
    ) -> Result<(), ShortcutRefused> {
        let Some(command) = command else {
            self.keyboard.shortcuts.clear();
            return Ok(());
        };
        let defaults = shortcuts::defaults_of(command).ok_or(ShortcutRefused::NotACommand)?;
        let mut next = self.clone();
        for default in defaults {
            if let Some(other) = self.holder_of(default, command) {
                if !take {
                    return Err(ShortcutRefused::Taken {
                        command: other.to_owned(),
                    });
                }
                next.drop_from(other, default);
            }
        }
        next.keyboard.shortcuts.remove(command);
        *self = next;
        Ok(())
    }

    /// Brings shortcuts edited by hand into shape: each written one way, without what is not a
    /// shortcut or cannot be used, once, and at most as many as a command can have. A list whose
    /// every entry was dropped is taken out, so a typo leaves the command its defaults rather than
    /// none; a list that was empty stays empty, since that means no shortcut (ADR 0102).
    fn tidy_shortcuts(&mut self) {
        let changed = std::mem::take(&mut self.keyboard.shortcuts);
        for (command, written) in changed {
            // Text that cannot name a command is dropped. A command this version does not know is
            // kept, for the version that does.
            if !is_command_id(&command) {
                tracing::warn!(command, "a shortcut setting for no command was dropped");
                continue;
            }
            let mut kept: Vec<String> = Vec::new();
            for text in &written {
                match shortcuts::canonical(text) {
                    Some(shortcut) if !shortcuts::allowed_for(&command, &shortcut) => {
                        tracing::warn!(
                            command,
                            shortcut,
                            "a shortcut that cannot be used was dropped"
                        );
                    }
                    Some(shortcut) => {
                        if !kept.iter().any(|held| shortcuts::same(held, &shortcut)) {
                            kept.push(shortcut);
                        }
                    }
                    None => tracing::warn!(command, text, "a shortcut that is not one was dropped"),
                }
            }
            if kept.len() > MAX_SHORTCUTS_PER_COMMAND {
                tracing::warn!(
                    command,
                    "shortcuts past the most a command can have were dropped"
                );
                kept.truncate(MAX_SHORTCUTS_PER_COMMAND);
            }
            if kept.is_empty() && !written.is_empty() {
                continue;
            }
            self.keyboard.shortcuts.insert(command, kept);
        }
    }

    /// Puts one setting back to its default.
    pub fn reset(&mut self, key: SettingKey) {
        let defaults = Self::default();
        match key {
            SettingKey::GeneralOnStartup => self.general.on_startup = defaults.general.on_startup,
            SettingKey::GeneralCheckForUpdates => {
                self.general.check_for_updates = defaults.general.check_for_updates;
            }
            SettingKey::GeneralRegionalFormat => {
                self.general.regional_format = defaults.general.regional_format;
            }
            SettingKey::AppearanceTheme => self.appearance.theme = defaults.appearance.theme,
            SettingKey::AppearanceCornerRadius => {
                self.appearance.corner_radius = defaults.appearance.corner_radius;
            }
            SettingKey::AppearanceZoom => self.appearance.zoom = defaults.appearance.zoom,
            SettingKey::AppearanceFollowTextSize => {
                self.appearance.follow_text_size = defaults.appearance.follow_text_size;
            }
            SettingKey::AppearanceCodeFontSize => {
                self.appearance.code_font_size = defaults.appearance.code_font_size;
            }
            SettingKey::AppearanceCodeLigatures => {
                self.appearance.code_ligatures = defaults.appearance.code_ligatures;
            }
            SettingKey::AppearanceReduceMotion => {
                self.appearance.reduce_motion = defaults.appearance.reduce_motion;
            }
            SettingKey::AppearanceSmoothScrolling => {
                self.appearance.smooth_scrolling = defaults.appearance.smooth_scrolling;
            }
            SettingKey::AppearanceTranscriptView => {
                self.appearance.transcript_view = defaults.appearance.transcript_view;
            }
            SettingKey::AppearanceRowDetail => {
                self.appearance.row_detail = defaults.appearance.row_detail;
            }
            SettingKey::AppearanceShowStatusBar => {
                self.appearance.show_status_bar = defaults.appearance.show_status_bar;
            }
            SettingKey::LayoutSidebarWidth => {
                self.layout.sidebar_width = defaults.layout.sidebar_width;
            }
            SettingKey::LayoutInspectorWidth => {
                self.layout.inspector_width = defaults.layout.inspector_width;
            }
            SettingKey::NotificationsDesktop => {
                self.notifications.desktop = defaults.notifications.desktop;
            }
            SettingKey::AgentsShowUsageLimits => {
                self.agents.show_usage_limits = defaults.agents.show_usage_limits;
            }
            SettingKey::AgentsAllowBypassPermissions => {
                self.agents.allow_bypass_permissions = defaults.agents.allow_bypass_permissions;
            }
            SettingKey::AgentsKeepAwake => self.agents.keep_awake = defaults.agents.keep_awake,
            SettingKey::AdvancedLogLevel => self.advanced.log_level = defaults.advanced.log_level,
            SettingKey::AdvancedDeveloperMode => {
                self.advanced.developer_mode = defaults.advanced.developer_mode;
            }
            SettingKey::AdvancedHardwareAcceleration => {
                self.advanced.hardware_acceleration = defaults.advanced.hardware_acceleration;
            }
        }
    }

    /// Brings every number back inside its limits. A hand-edited file may hold any number; the app
    /// takes the nearest allowed one instead of refusing the whole file.
    pub fn clamp(&mut self) {
        self.appearance.zoom = self.appearance.zoom.clamp(ZOOM_RANGE.0, ZOOM_RANGE.1);
        self.appearance.code_font_size = self
            .appearance
            .code_font_size
            .clamp(CODE_FONT_SIZE_RANGE.0, CODE_FONT_SIZE_RANGE.1);
        self.layout.sidebar_width = self
            .layout
            .sidebar_width
            .clamp(SIDEBAR_WIDTH_RANGE.0, SIDEBAR_WIDTH_RANGE.1);
        self.layout.inspector_width = self
            .layout
            .inspector_width
            .clamp(INSPECTOR_WIDTH_RANGE.0, INSPECTOR_WIDTH_RANGE.1);
        // A hand-edited shortcut that is not one is dropped, the rest of the file is kept.
        self.tidy_shortcuts();
    }
}

/// Brings each number setting in `file`, the settings as JSON, to the nearest whole number inside
/// its limits: a fraction is rounded, and a number below or above the limits, however far, becomes
/// the limit. A value that is not a number is left for reading to refuse.
pub fn normalize_numbers(file: &mut serde_json::Value) {
    let limits = [
        (
            "/appearance/zoom",
            f64::from(ZOOM_RANGE.0),
            f64::from(ZOOM_RANGE.1),
        ),
        (
            "/appearance/codeFontSize",
            f64::from(CODE_FONT_SIZE_RANGE.0),
            f64::from(CODE_FONT_SIZE_RANGE.1),
        ),
        (
            "/layout/sidebarWidth",
            f64::from(SIDEBAR_WIDTH_RANGE.0),
            f64::from(SIDEBAR_WIDTH_RANGE.1),
        ),
        (
            "/layout/inspectorWidth",
            f64::from(INSPECTOR_WIDTH_RANGE.0),
            f64::from(INSPECTOR_WIDTH_RANGE.1),
        ),
    ];
    for (pointer, low, high) in limits {
        if let Some(value) = file.pointer_mut(pointer)
            && let Some(number) = value.as_f64()
        {
            // The limits are whole numbers that fit a `u16`, so the cast is exact.
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let whole = number.round().clamp(low, high) as u64;
            *value = serde_json::Value::from(whole);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_defaults_are_the_ones_in_the_plan() {
        let settings = Settings::default();

        assert_eq!(settings.version, CURRENT_VERSION);
        assert_eq!(settings.general.on_startup, OnStartup::Restore);
        assert!(settings.general.check_for_updates);
        assert_eq!(settings.general.regional_format, RegionalFormat::System);
        assert_eq!(settings.appearance.theme, Theme::System);
        assert_eq!(settings.appearance.corner_radius, CornerRadius::Default);
        assert_eq!(settings.appearance.zoom, 100);
        assert!(settings.appearance.follow_text_size);
        assert_eq!(settings.appearance.code_font_size, 13);
        assert!(!settings.appearance.code_ligatures);
        assert_eq!(settings.appearance.reduce_motion, ReduceMotion::System);
        assert!(settings.appearance.smooth_scrolling);
        assert!(settings.appearance.show_status_bar);
        assert_eq!(settings.appearance.transcript_view, TranscriptView::Normal);
        assert_eq!(settings.appearance.row_detail, RowDetail::Title);
        assert!(settings.notifications.desktop);
        assert!(settings.agents.show_usage_limits);
        assert!(!settings.agents.allow_bypass_permissions);
        assert_eq!(settings.agents.keep_awake, KeepAwake::Off);
        assert_eq!(settings.advanced.log_level, LogLevel::Info);
        assert!(!settings.advanced.developer_mode);
        assert!(settings.advanced.hardware_acceleration);
    }

    #[test]
    fn are_written_the_way_a_person_would_write_them() {
        let value = serde_json::to_value(Settings::default()).unwrap();

        assert_eq!(
            value,
            serde_json::json!({
                "version": 3,
                "general": {
                    "onStartup": "restore",
                    "checkForUpdates": true,
                    "regionalFormat": "system"
                },
                "appearance": {
                    "theme": "system",
                    "cornerRadius": "default",
                    "zoom": 100,
                    "followTextSize": true,
                    "codeFontSize": 13,
                    "codeLigatures": false,
                    "reduceMotion": "system",
                    "smoothScrolling": true,
                    "showStatusBar": true,
                    "transcriptView": "normal",
                    "rowDetail": "title"
                },
                "layout": { "sidebarWidth": 260, "inspectorWidth": 320 },
                "notifications": { "desktop": true },
                "agents": {
                    "showUsageLimits": true,
                    "allowBypassPermissions": false,
                    "keepAwake": "off"
                },
                "keyboard": { "shortcuts": {} },
                "advanced": {
                    "logLevel": "info",
                    "developerMode": false,
                    "hardwareAcceleration": true
                }
            })
        );
    }

    #[test]
    fn a_change_replaces_only_its_own_setting() {
        let mut settings = Settings::default();

        settings.apply(SettingChange::AppearanceTheme(Theme::Dark));

        let mut expected = Settings::default();
        expected.appearance.theme = Theme::Dark;
        assert_eq!(settings, expected);
    }

    #[test]
    fn every_change_reaches_its_setting() {
        let mut settings = Settings::default();

        settings.apply(SettingChange::GeneralOnStartup(OnStartup::Fresh));
        settings.apply(SettingChange::GeneralCheckForUpdates(false));
        settings.apply(SettingChange::GeneralRegionalFormat(
            RegionalFormat::English,
        ));
        settings.apply(SettingChange::AppearanceCornerRadius(CornerRadius::None));
        settings.apply(SettingChange::AppearanceZoom(150));
        settings.apply(SettingChange::AppearanceFollowTextSize(false));
        settings.apply(SettingChange::AppearanceCodeFontSize(16));
        settings.apply(SettingChange::AppearanceCodeLigatures(true));
        settings.apply(SettingChange::AppearanceReduceMotion(ReduceMotion::On));
        settings.apply(SettingChange::AppearanceSmoothScrolling(false));
        settings.apply(SettingChange::AppearanceShowStatusBar(false));
        settings.apply(SettingChange::AppearanceTranscriptView(
            TranscriptView::Verbose,
        ));
        settings.apply(SettingChange::AppearanceRowDetail(RowDetail::Details));
        settings.apply(SettingChange::LayoutSidebarWidth(300));
        settings.apply(SettingChange::LayoutInspectorWidth(400));
        settings.apply(SettingChange::NotificationsDesktop(false));
        settings.apply(SettingChange::AgentsShowUsageLimits(false));
        settings.apply(SettingChange::AgentsAllowBypassPermissions(true));
        settings.apply(SettingChange::AgentsKeepAwake(KeepAwake::ComputerAndScreen));
        settings.apply(SettingChange::AdvancedLogLevel(LogLevel::Debug));
        settings.apply(SettingChange::AdvancedDeveloperMode(true));
        settings.apply(SettingChange::AdvancedHardwareAcceleration(false));

        assert!(!settings.agents.show_usage_limits);
        assert!(settings.agents.allow_bypass_permissions);
        assert_eq!(settings.agents.keep_awake, KeepAwake::ComputerAndScreen);
        assert_eq!(settings.advanced.log_level, LogLevel::Debug);
        assert!(settings.advanced.developer_mode);
        assert!(!settings.advanced.hardware_acceleration);
        assert_eq!(settings.general.on_startup, OnStartup::Fresh);
        assert!(!settings.general.check_for_updates);
        assert_eq!(settings.general.regional_format, RegionalFormat::English);
        assert!(!settings.appearance.follow_text_size);
        assert_eq!(settings.appearance.corner_radius, CornerRadius::None);
        assert_eq!(settings.appearance.zoom, 150);
        assert_eq!(settings.appearance.code_font_size, 16);
        assert!(settings.appearance.code_ligatures);
        assert_eq!(settings.appearance.reduce_motion, ReduceMotion::On);
        assert_eq!(settings.appearance.transcript_view, TranscriptView::Verbose);
        assert_eq!(settings.appearance.row_detail, RowDetail::Details);
        assert!(!settings.appearance.smooth_scrolling);
        assert!(!settings.appearance.show_status_bar);
        assert_eq!(settings.layout.sidebar_width, 300);
        assert_eq!(settings.layout.inspector_width, 400);
        assert!(!settings.notifications.desktop);
    }

    #[test]
    fn numbers_stay_inside_their_limits() {
        let mut settings = Settings::default();

        settings.apply(SettingChange::AppearanceZoom(500));
        assert_eq!(settings.appearance.zoom, 200);
        settings.apply(SettingChange::AppearanceZoom(10));
        assert_eq!(settings.appearance.zoom, 80);
        settings.apply(SettingChange::AppearanceCodeFontSize(30));
        assert_eq!(settings.appearance.code_font_size, 20);
        settings.apply(SettingChange::AppearanceCodeFontSize(2));
        assert_eq!(settings.appearance.code_font_size, 11);
        settings.apply(SettingChange::LayoutSidebarWidth(5000));
        assert_eq!(settings.layout.sidebar_width, 480);
        settings.apply(SettingChange::LayoutInspectorWidth(1));
        assert_eq!(settings.layout.inspector_width, 240);
    }

    #[test]
    fn a_hand_edited_number_out_of_range_is_brought_back_inside() {
        let mut settings = Settings::default();
        settings.appearance.zoom = 999;
        settings.appearance.code_font_size = 0;
        settings.layout.sidebar_width = 0;

        settings.clamp();

        assert_eq!(settings.appearance.zoom, 200);
        assert_eq!(settings.appearance.code_font_size, 11);
        assert_eq!(settings.layout.sidebar_width, 180);
    }

    /// A settings value with every setting away from its default.
    fn all_changed() -> Settings {
        let mut settings = Settings::default();
        settings.apply(SettingChange::GeneralOnStartup(OnStartup::Fresh));
        settings.apply(SettingChange::GeneralCheckForUpdates(false));
        settings.apply(SettingChange::GeneralRegionalFormat(
            RegionalFormat::English,
        ));
        settings.apply(SettingChange::AppearanceTheme(Theme::Dark));
        settings.apply(SettingChange::AppearanceCornerRadius(CornerRadius::None));
        settings.apply(SettingChange::AppearanceZoom(150));
        settings.apply(SettingChange::AppearanceFollowTextSize(false));
        settings.apply(SettingChange::AppearanceCodeFontSize(16));
        settings.apply(SettingChange::AppearanceCodeLigatures(true));
        settings.apply(SettingChange::AppearanceReduceMotion(ReduceMotion::On));
        settings.apply(SettingChange::AppearanceSmoothScrolling(false));
        settings.apply(SettingChange::AppearanceShowStatusBar(false));
        settings.apply(SettingChange::AppearanceTranscriptView(
            TranscriptView::Verbose,
        ));
        settings.apply(SettingChange::AppearanceRowDetail(RowDetail::Details));
        settings.apply(SettingChange::LayoutSidebarWidth(300));
        settings.apply(SettingChange::LayoutInspectorWidth(400));
        settings.apply(SettingChange::NotificationsDesktop(false));
        settings.apply(SettingChange::AgentsShowUsageLimits(false));
        settings.apply(SettingChange::AgentsAllowBypassPermissions(true));
        settings.apply(SettingChange::AgentsKeepAwake(KeepAwake::ComputerAndScreen));
        settings.apply(SettingChange::AdvancedLogLevel(LogLevel::Debug));
        settings.apply(SettingChange::AdvancedDeveloperMode(true));
        settings.apply(SettingChange::AdvancedHardwareAcceleration(false));
        settings
    }

    #[test]
    fn a_setting_can_be_reset_on_its_own() {
        let mut settings = all_changed();

        settings.reset(SettingKey::AppearanceZoom);

        let mut expected = all_changed();
        expected.appearance.zoom = 100;
        assert_eq!(settings, expected, "the others are left alone");
    }

    #[test]
    fn every_setting_can_be_reset_and_each_reset_changes_exactly_one() {
        let changed = all_changed();
        for key in SettingKey::ALL {
            let mut settings = changed.clone();

            settings.reset(key);

            let json = |value: &Settings| serde_json::to_value(value).unwrap();
            let (before, after) = (json(&changed), json(&settings));
            let mut differing = 0;
            for (group, fields) in before.as_object().unwrap() {
                if let Some(fields) = fields.as_object() {
                    for (field, value) in fields {
                        if after[group][field] != *value {
                            differing += 1;
                        }
                    }
                }
            }
            assert_eq!(differing, 1, "{key:?} resets exactly one setting");
        }
    }

    fn shortcuts_of(settings: &Settings, command: &str) -> Vec<String> {
        settings.shortcuts_of(command)
    }

    #[test]
    fn a_recorded_shortcut_takes_the_place_of_the_one_clicked_written_one_way() {
        let mut settings = Settings::default();

        settings
            .assign_shortcut("palette.open", Some("Ctrl+K"), "shift+ctrl+o", false)
            .unwrap();

        assert_eq!(
            shortcuts_of(&settings, "palette.open"),
            ["Ctrl+Shift+O", "Ctrl+Shift+P"]
        );
        assert_eq!(settings.keyboard.shortcuts.len(), 1);
    }

    #[test]
    fn a_shortcut_can_be_added_up_to_the_most_a_command_can_have() {
        let mut settings = Settings::default();

        settings
            .assign_shortcut("palette.open", None, "Ctrl+Shift+O", false)
            .unwrap();
        assert_eq!(
            settings.assign_shortcut("palette.open", None, "Ctrl+Shift+U", false),
            Err(ShortcutRefused::TooMany)
        );

        assert_eq!(
            shortcuts_of(&settings, "palette.open"),
            ["Ctrl+K", "Ctrl+Shift+P", "Ctrl+Shift+O"]
        );
    }

    #[test]
    fn a_shortcut_another_command_has_is_refused_and_nothing_changes() {
        let mut settings = Settings::default();

        assert_eq!(
            settings.assign_shortcut("palette.open", Some("Ctrl+K"), "ctrl+b", false),
            Err(ShortcutRefused::Taken {
                command: "sidebar.toggle".to_owned()
            })
        );

        assert_eq!(settings, Settings::default());
    }

    #[test]
    fn a_shortcut_taken_from_another_command_moves_in_one_change() {
        let mut settings = Settings::default();

        settings
            .assign_shortcut("palette.open", Some("Ctrl+K"), "Ctrl+B", true)
            .unwrap();

        assert_eq!(
            shortcuts_of(&settings, "palette.open"),
            ["Ctrl+B", "Ctrl+Shift+P"]
        );
        assert_eq!(
            shortcuts_of(&settings, "sidebar.toggle"),
            Vec::<String>::new()
        );
    }

    #[test]
    fn a_shortcut_that_cannot_be_used_is_refused() {
        let mut settings = Settings::default();

        for (command, shortcut, refused) in [
            (
                "palette.open",
                "Alt+F4",
                ShortcutRefused::Problem(ShortcutProblem::Reserved),
            ),
            (
                "palette.open",
                "Ctrl+C",
                ShortcutRefused::Problem(ShortcutProblem::Editing),
            ),
            (
                "palette.open",
                "Ctrl+Alt+K",
                ShortcutRefused::Problem(ShortcutProblem::Altgr),
            ),
            (
                "palette.open",
                "Escape",
                ShortcutRefused::Problem(ShortcutProblem::NeedsModifier),
            ),
            ("palette.open", "Ctrl+shift", ShortcutRefused::NotAShortcut),
            ("no.such.command", "Ctrl+9", ShortcutRefused::NotACommand),
        ] {
            assert_eq!(
                settings.assign_shortcut(command, None, shortcut, false),
                Err(refused),
                "{command}: {shortcut}"
            );
        }
        assert_eq!(settings, Settings::default());
    }

    #[test]
    fn a_command_may_have_its_own_default_even_when_others_may_not() {
        let mut settings = Settings::default();
        settings.remove_shortcut("reply.stop", "Escape").unwrap();

        settings
            .assign_shortcut("reply.stop", None, "escape", false)
            .unwrap();

        assert_eq!(shortcuts_of(&settings, "reply.stop"), ["Escape"]);
    }

    #[test]
    fn recording_a_shortcut_the_command_already_has_changes_nothing() {
        let mut settings = Settings::default();

        settings
            .assign_shortcut("palette.open", Some("Ctrl+K"), "Ctrl+Shift+P", false)
            .unwrap();

        assert_eq!(settings, Settings::default());
    }

    #[test]
    fn a_shortcut_can_be_removed_and_a_command_left_without_one() {
        let mut settings = Settings::default();

        settings
            .remove_shortcut("sidebar.toggle", "ctrl+b")
            .unwrap();

        assert_eq!(
            settings.keyboard.shortcuts["sidebar.toggle"],
            Vec::<String>::new()
        );
    }

    #[test]
    fn a_reset_that_would_give_two_commands_one_shortcut_is_refused_until_asked_to_take_it() {
        let mut settings = Settings::default();
        settings
            .assign_shortcut("sidebar.toggle", Some("Ctrl+B"), "Ctrl+Shift+B", false)
            .unwrap();
        settings
            .assign_shortcut("palette.open", None, "Ctrl+B", false)
            .unwrap();
        let before = settings.clone();

        assert_eq!(
            settings.reset_shortcuts(Some("sidebar.toggle"), false),
            Err(ShortcutRefused::Taken {
                command: "palette.open".to_owned()
            })
        );
        assert_eq!(settings, before);

        settings
            .reset_shortcuts(Some("sidebar.toggle"), true)
            .unwrap();
        assert_eq!(shortcuts_of(&settings, "sidebar.toggle"), ["Ctrl+B"]);
        assert_eq!(
            shortcuts_of(&settings, "palette.open"),
            ["Ctrl+K", "Ctrl+Shift+P"]
        );
    }

    #[test]
    fn one_command_or_all_of_them_can_go_back_to_their_defaults() {
        let mut settings = Settings::default();
        settings
            .assign_shortcut("palette.open", Some("Ctrl+K"), "Ctrl+Shift+O", false)
            .unwrap();
        settings
            .remove_shortcut("sidebar.toggle", "Ctrl+B")
            .unwrap();

        settings
            .reset_shortcuts(Some("palette.open"), false)
            .unwrap();
        assert!(!settings.keyboard.shortcuts.contains_key("palette.open"));
        assert!(settings.keyboard.shortcuts.contains_key("sidebar.toggle"));

        settings.reset_shortcuts(None, false).unwrap();
        assert!(settings.keyboard.shortcuts.is_empty());
    }

    #[test]
    fn a_hand_edited_shortcut_is_written_one_way_and_one_that_is_not_a_shortcut_is_dropped() {
        let mut settings = Settings::default();
        settings.keyboard.shortcuts.insert(
            "palette.open".to_owned(),
            vec![
                "ctrl+k".to_owned(),
                "nonsense++".to_owned(),
                "Ctrl+shift".to_owned(),
                "Ctrl+K".to_owned(),
            ],
        );
        settings
            .keyboard
            .shortcuts
            .insert("bad id!".to_owned(), vec!["Ctrl+9".to_owned()]);

        settings.clamp();

        assert_eq!(settings.keyboard.shortcuts.len(), 1);
        assert_eq!(settings.keyboard.shortcuts["palette.open"], ["Ctrl+K"]);
    }

    #[test]
    fn a_hand_edited_typo_does_not_leave_the_command_without_its_default() {
        let mut settings = Settings::default();
        settings
            .keyboard
            .shortcuts
            .insert("sidebar.toggle".to_owned(), vec!["Ctrl+Bee+".to_owned()]);
        settings
            .keyboard
            .shortcuts
            .insert("inspector.toggle".to_owned(), vec![]);

        settings.clamp();

        assert!(!settings.keyboard.shortcuts.contains_key("sidebar.toggle"));
        assert_eq!(shortcuts_of(&settings, "sidebar.toggle"), ["Ctrl+B"]);
        assert_eq!(
            settings.keyboard.shortcuts["inspector.toggle"],
            Vec::<String>::new(),
            "an empty list is meant: the command has no shortcut"
        );
    }

    #[test]
    fn a_hand_edited_shortcut_that_cannot_be_used_is_dropped_and_at_most_three_are_kept() {
        let mut settings = Settings::default();
        settings.keyboard.shortcuts.insert(
            "palette.open".to_owned(),
            ["Alt+F4", "Ctrl+1", "Ctrl+2", "Ctrl+3", "Ctrl+4"]
                .map(str::to_owned)
                .to_vec(),
        );
        settings
            .keyboard
            .shortcuts
            .insert("reply.stop".to_owned(), vec!["Escape".to_owned()]);

        settings.clamp();

        assert_eq!(
            settings.keyboard.shortcuts["palette.open"],
            ["Ctrl+1", "Ctrl+2", "Ctrl+3"]
        );
        assert_eq!(settings.keyboard.shortcuts["reply.stop"], ["Escape"]);
    }

    #[test]
    fn unknown_keys_are_ignored_so_a_schema_reference_or_a_future_setting_does_no_harm() {
        let settings: Settings = serde_json::from_str(
            r#"{"$schema":"./settings.schema.json","version":1,"general":{"onStartup":"restore","checkForUpdates":true,"regionalFormat":"windows","future":1},"appearance":{"theme":"dark","cornerRadius":"default","zoom":100,"followTextSize":true,"codeFontSize":13,"codeLigatures":false,"reduceMotion":"system","smoothScrolling":true,"showStatusBar":true,"transcriptView":"normal","rowDetail":"title"},"layout":{"sidebarWidth":260,"inspectorWidth":320},"notifications":{"desktop":true},"agents":{"showUsageLimits":true,"allowBypassPermissions":false,"keepAwake":"off"},"keyboard":{"shortcuts":{}},"advanced":{"logLevel":"info","developerMode":false,"hardwareAcceleration":true},"extra":1}"#,
        )
        .unwrap();

        assert_eq!(settings.appearance.theme, Theme::Dark);
    }

    #[test]
    fn the_regional_format_once_called_windows_is_still_read_as_the_system_one() {
        let format: RegionalFormat = serde_json::from_str(r#""windows""#).unwrap();

        assert_eq!(format, RegionalFormat::System);
        assert_eq!(
            serde_json::to_value(RegionalFormat::System).unwrap(),
            "system"
        );
    }

    #[test]
    fn a_value_that_does_not_exist_is_an_error() {
        let text =
            |group: &str, key: &str, value: &str| format!(r#"{{"{group}":{{"{key}":{value}}}}}"#);
        for bad in [
            text("appearance", "theme", r#""purple""#),
            text("appearance", "cornerRadius", r#""round""#),
            text("general", "onStartup", r#""sometimes""#),
            text("appearance", "reduceMotion", r#""maybe""#),
            text("general", "regionalFormat", r#""klingon""#),
            text("advanced", "logLevel", r#""shouting""#),
        ] {
            assert!(serde_json::from_str::<Settings>(&bad).is_err(), "{bad}");
        }
    }
}
