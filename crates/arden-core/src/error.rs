//! Typed errors with stable codes (ADR 0008).

use std::fmt;

use serde::{Deserialize, Serialize};
use specta::Type;
use strum::EnumIter;

/// Every error a user can see. The written form, `ARD-<AREA>-<NNN>`, is stable and appears both on
/// the error screen and in the logs. Codes are listed in `docs/error-codes.md`, and a test keeps
/// that page in sync with this enum. Never reuse or renumber a code.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type, EnumIter)]
pub enum ErrorCode {
    /// Something went wrong that nobody planned for.
    #[serde(rename = "ARD-APP-001")]
    Unexpected,
    /// The UI hit an error it could not handle.
    #[serde(rename = "ARD-APP-002")]
    UiFailure,
    /// Arden Code could not get ready to reset itself.
    #[serde(rename = "ARD-APP-003")]
    ResetApp,
    /// A link was not opened: it is not allowed, or Windows could not open it.
    #[serde(rename = "ARD-APP-004")]
    LinkNotOpened,
    /// A notification could not be shown.
    #[serde(rename = "ARD-APP-005")]
    NotificationNotShown,
    /// A reset could not finish, so the settings were kept and the next start tries again.
    #[serde(rename = "ARD-APP-006")]
    ResetUnfinished,
    /// A reset could not finish after the settings were removed; the next start tries again.
    #[serde(rename = "ARD-APP-007")]
    ResetUnfinishedSettingsRemoved,
    /// The settings could not be saved.
    #[serde(rename = "ARD-SET-001")]
    SettingsSave,
    /// The settings file was not valid, so the defaults are in use.
    #[serde(rename = "ARD-SET-002")]
    SettingsInvalid,
    /// A settings file could not be imported.
    #[serde(rename = "ARD-SET-003")]
    SettingsImport,
    /// The settings could not be exported.
    #[serde(rename = "ARD-SET-004")]
    SettingsExport,
    /// `settings.json` could not be opened.
    #[serde(rename = "ARD-SET-005")]
    SettingsOpen,
    /// `settings.json` is left as it is and nothing is saved to it, because it could not be kept
    /// aside or read.
    #[serde(rename = "ARD-SET-006")]
    SettingsReadOnly,
    /// `settings.json` was made by a newer Arden Code, so it is left as it is and the defaults are
    /// in use without being saved.
    #[serde(rename = "ARD-SET-007")]
    SettingsNewer,
    /// A shortcut was not changed: another command has it, it cannot be used, or the shortcuts
    /// changed meanwhile (ADR 0102).
    #[serde(rename = "ARD-SET-008")]
    ShortcutRefused,
    /// The logs folder could not be opened.
    #[serde(rename = "ARD-LOG-001")]
    LogsFolder,
    /// The diagnostics bundle could not be written.
    #[serde(rename = "ARD-LOG-002")]
    DiagnosticsExport,
    /// That the person was told about a crash could not be remembered, so it is offered again at
    /// the next start.
    #[serde(rename = "ARD-LOG-003")]
    CrashesNotAcknowledged,
    /// A session or project does not exist any more.
    #[serde(rename = "ARD-AGT-001")]
    SessionNotFound,
    /// A message was sent while the agent was still answering the last one.
    #[serde(rename = "ARD-AGT-002")]
    TurnRunning,
    /// The sessions could not be saved, so they last only until Arden Code closes.
    #[serde(rename = "ARD-AGT-003")]
    SessionsNotSaved,
    /// The saved sessions could not be read, so Arden Code started without them.
    #[serde(rename = "ARD-AGT-004")]
    SessionsUnreadable,
    /// The session is archived, so it takes no message, name or pin until it is unarchived.
    #[serde(rename = "ARD-AGT-005")]
    SessionArchived,
    /// A name given to a session is empty or too long.
    #[serde(rename = "ARD-AGT-006")]
    SessionNameInvalid,
    /// Claude Code (`claude`) was not found, so Claude cannot start.
    #[serde(rename = "ARD-AGT-007")]
    ClaudeNotInstalled,
    /// The installed Claude Code is older than the minimum version.
    #[serde(rename = "ARD-AGT-008")]
    ClaudeTooOld,
    /// Claude Code is not signed in.
    #[serde(rename = "ARD-AGT-009")]
    ClaudeSignedOut,
    /// Claude Code could not start, or stopped in the middle of a reply.
    #[serde(rename = "ARD-AGT-010")]
    ClaudeStopped,
    /// Claude Code answered in a way Arden Code does not understand.
    #[serde(rename = "ARD-AGT-011")]
    ClaudeNotUnderstood,
    /// Only npm's claude.cmd was found, with no Claude Code program beside it.
    #[serde(rename = "ARD-AGT-012")]
    ClaudeNpmWrapper,
    /// Claude could not answer, for a reason Claude Code gave.
    #[serde(rename = "ARD-AGT-013")]
    ClaudeCouldNotAnswer,
    /// A session's agent or project was to change after its first message.
    #[serde(rename = "ARD-AGT-014")]
    SessionNotEmpty,
    /// An approval request was answered when it no longer waited for an answer.
    #[serde(rename = "ARD-AGT-015")]
    RequestNotWaiting,
    /// Claude was asked to work in a project whose folder the person has not trusted.
    #[serde(rename = "ARD-AGT-016")]
    ProjectNotTrusted,
    /// The Playground was to be removed; it always stays.
    #[serde(rename = "ARD-AGT-017")]
    PlaygroundStays,
    /// The agent refused the permission mode chosen, and kept the one it was in.
    #[serde(rename = "ARD-AGT-018")]
    PermissionModeRefused,
    /// Bypass permissions was chosen while Settings does not allow it.
    #[serde(rename = "ARD-AGT-019")]
    BypassNotAllowed,
    /// Plugins need a newer Claude Code than the one installed.
    #[serde(rename = "ARD-AGT-020")]
    PluginsNeedNewerClaude,
    /// A plugin command failed, for a reason Claude Code gave.
    #[serde(rename = "ARD-AGT-021")]
    PluginCommandFailed,
    /// A plugin command answered in a way Arden Code does not understand.
    #[serde(rename = "ARD-AGT-022")]
    PluginAnswerNotUnderstood,
    /// A plugin command took too long, and was ended.
    #[serde(rename = "ARD-AGT-023")]
    PluginCommandTooLong,
    /// Arden Code did not run a plugin command: what it names is not one it passes on.
    #[serde(rename = "ARD-AGT-024")]
    PluginCommandRefused,
    /// Git could not read the changes in a project (ADR 0070).
    #[serde(rename = "ARD-AGT-025")]
    ChangesUnreadable,
    /// A session was to be rewound while its agent was answering or waited for an answer
    /// (ADR 0071).
    #[serde(rename = "ARD-AGT-026")]
    RewindWhileReplying,
    /// A session could not be rewound to a message in the way chosen (ADR 0071).
    #[serde(rename = "ARD-AGT-027")]
    RewindUnavailable,
    /// Claude Code did not rewind the files, so nothing was rewound (ADR 0071).
    #[serde(rename = "ARD-AGT-028")]
    FilesNotRewound,
    /// Claude Code rewound the files, but the turns could not be saved as cut back (ADR 0071).
    #[serde(rename = "ARD-AGT-029")]
    TurnsNotRewound,
    /// Only a Claude session can have added folders or move to another project (ADR 0074).
    #[serde(rename = "ARD-AGT-030")]
    FoldersClaudeOnly,
    /// A typed folder was not found, or is a file (ADR 0074).
    #[serde(rename = "ARD-AGT-031")]
    FolderNotFound,
    /// A typed folder is a network folder, which Claude Code does not take (ADR 0074).
    #[serde(rename = "ARD-AGT-032")]
    NetworkFolder,
    /// A side question was asked where there is no Claude conversation to ask about: another
    /// agent's session, or one Claude has not answered yet (ADR 0075).
    #[serde(rename = "ARD-AGT-033")]
    SideQuestionTooSoon,
    /// A session was to be copied before Claude has answered a message in it (ADR 0076).
    #[serde(rename = "ARD-AGT-034")]
    CopyTooSoon,
    /// A memory file or the auto memory folder could not be created or opened (ADR 0079).
    #[serde(rename = "ARD-AGT-035")]
    MemoryFileNotOpened,
    /// A settings file of Claude Code is there and does not parse, so Claude Code skips it
    /// (ADR 0079).
    #[serde(rename = "ARD-AGT-036")]
    SettingsFileBroken,
    /// A settings file of Claude Code could not be opened (ADR 0079).
    #[serde(rename = "ARD-AGT-037")]
    SettingsFileNotOpened,
    /// A settings file of Claude Code could not be written, or is not one Arden Code writes
    /// (ADR 0079).
    #[serde(rename = "ARD-AGT-038")]
    SettingsFileNotWritten,
    /// The sessions file was made by a newer Arden Code, so it was left as it is and sessions are
    /// kept in memory.
    #[serde(rename = "ARD-AGT-039")]
    SessionsNewer,
    /// A saved turn could not be read, so a note stands in its place.
    #[serde(rename = "ARD-AGT-040")]
    TurnUnreadable,
    /// An answer to an approval request, questions or a plan did not reach the agent, so the
    /// request still waits.
    #[serde(rename = "ARD-AGT-041")]
    AnswerNotDelivered,
    /// A session's folders did not change, because a reply runs or waits for an answer.
    #[serde(rename = "ARD-AGT-042")]
    FoldersWhileReplying,
    /// The agent did not take the person's Stop of a piece of background work, so it may still run.
    #[serde(rename = "ARD-AGT-043")]
    TaskNotStopped,
    /// Claude Code did not answer a rewind of the files in time, and was ended: some of the files
    /// may be back (ADR 0071).
    #[serde(rename = "ARD-AGT-044")]
    FilesRewindUnsettled,
    /// A turn that could not be read was not saved to the file chosen (ADR 0101).
    #[serde(rename = "ARD-AGT-045")]
    TurnNotSaved,
    /// Programs cannot be started and supervised on this computer.
    #[serde(rename = "ARD-PROC-001")]
    ProcessSupervisor,
    /// The update could not be installed.
    #[serde(rename = "ARD-UPD-001")]
    UpdateInstall,
    /// Windows' window menu could not be opened.
    #[serde(rename = "ARD-WIN-001")]
    WindowsSystemMenu,
    /// The web engine that draws the window stopped and was started again.
    #[serde(rename = "ARD-WIN-002")]
    WebEngineFailed,
}

impl ErrorCode {
    /// The code as written, such as `ARD-WIN-001`.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Unexpected => "ARD-APP-001",
            Self::UiFailure => "ARD-APP-002",
            Self::ResetApp => "ARD-APP-003",
            Self::LinkNotOpened => "ARD-APP-004",
            Self::NotificationNotShown => "ARD-APP-005",
            Self::ResetUnfinished => "ARD-APP-006",
            Self::ResetUnfinishedSettingsRemoved => "ARD-APP-007",
            Self::SettingsSave => "ARD-SET-001",
            Self::SettingsInvalid => "ARD-SET-002",
            Self::SettingsImport => "ARD-SET-003",
            Self::SettingsExport => "ARD-SET-004",
            Self::SettingsOpen => "ARD-SET-005",
            Self::SettingsReadOnly => "ARD-SET-006",
            Self::SettingsNewer => "ARD-SET-007",
            Self::ShortcutRefused => "ARD-SET-008",
            Self::LogsFolder => "ARD-LOG-001",
            Self::DiagnosticsExport => "ARD-LOG-002",
            Self::CrashesNotAcknowledged => "ARD-LOG-003",
            Self::SessionNotFound => "ARD-AGT-001",
            Self::TurnRunning => "ARD-AGT-002",
            Self::SessionsNotSaved => "ARD-AGT-003",
            Self::SessionsUnreadable => "ARD-AGT-004",
            Self::SessionArchived => "ARD-AGT-005",
            Self::SessionNameInvalid => "ARD-AGT-006",
            Self::ClaudeNotInstalled => "ARD-AGT-007",
            Self::ClaudeTooOld => "ARD-AGT-008",
            Self::ClaudeSignedOut => "ARD-AGT-009",
            Self::ClaudeStopped => "ARD-AGT-010",
            Self::ClaudeNotUnderstood => "ARD-AGT-011",
            Self::ClaudeNpmWrapper => "ARD-AGT-012",
            Self::ClaudeCouldNotAnswer => "ARD-AGT-013",
            Self::SessionNotEmpty => "ARD-AGT-014",
            Self::RequestNotWaiting => "ARD-AGT-015",
            Self::ProjectNotTrusted => "ARD-AGT-016",
            Self::PlaygroundStays => "ARD-AGT-017",
            Self::PermissionModeRefused => "ARD-AGT-018",
            Self::BypassNotAllowed => "ARD-AGT-019",
            Self::PluginsNeedNewerClaude => "ARD-AGT-020",
            Self::PluginCommandFailed => "ARD-AGT-021",
            Self::PluginAnswerNotUnderstood => "ARD-AGT-022",
            Self::PluginCommandTooLong => "ARD-AGT-023",
            Self::PluginCommandRefused => "ARD-AGT-024",
            Self::ChangesUnreadable => "ARD-AGT-025",
            Self::RewindWhileReplying => "ARD-AGT-026",
            Self::RewindUnavailable => "ARD-AGT-027",
            Self::FilesNotRewound => "ARD-AGT-028",
            Self::TurnsNotRewound => "ARD-AGT-029",
            Self::FoldersClaudeOnly => "ARD-AGT-030",
            Self::FolderNotFound => "ARD-AGT-031",
            Self::NetworkFolder => "ARD-AGT-032",
            Self::SideQuestionTooSoon => "ARD-AGT-033",
            Self::CopyTooSoon => "ARD-AGT-034",
            Self::MemoryFileNotOpened => "ARD-AGT-035",
            Self::SettingsFileBroken => "ARD-AGT-036",
            Self::SettingsFileNotOpened => "ARD-AGT-037",
            Self::SettingsFileNotWritten => "ARD-AGT-038",
            Self::SessionsNewer => "ARD-AGT-039",
            Self::TurnUnreadable => "ARD-AGT-040",
            Self::AnswerNotDelivered => "ARD-AGT-041",
            Self::FoldersWhileReplying => "ARD-AGT-042",
            Self::TaskNotStopped => "ARD-AGT-043",
            Self::FilesRewindUnsettled => "ARD-AGT-044",
            Self::TurnNotSaved => "ARD-AGT-045",
            Self::ProcessSupervisor => "ARD-PROC-001",
            Self::UpdateInstall => "ARD-UPD-001",
            Self::WindowsSystemMenu => "ARD-WIN-001",
            Self::WebEngineFailed => "ARD-WIN-002",
        }
    }
}

/// The error every command returns: a code, the translation key of its message, and details for
/// the logs and for "Copy details".
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub code: ErrorCode,
    /// The key in the UI's language file that says what happened, why, and what to do.
    pub message_key: String,
    /// Technical detail that helps find the cause. Never shown as the message itself.
    pub details: Option<String>,
    /// The files or folders the message's action names, as they are on this computer, for the
    /// action to show in place of `{{paths}}`. Most errors name none.
    #[serde(default)]
    #[specta(optional)]
    pub paths: Vec<String>,
}

impl AppError {
    #[must_use]
    pub fn new(code: ErrorCode) -> Self {
        Self {
            code,
            message_key: format!("errors.{}", code.as_str()),
            details: None,
            paths: Vec::new(),
        }
    }

    /// Names the files or folders the message's action points the person to, once each.
    #[must_use]
    pub fn with_paths<'a>(mut self, paths: impl IntoIterator<Item = &'a std::path::Path>) -> Self {
        for path in paths {
            let shown = path.display().to_string();
            if !self.paths.contains(&shown) {
                self.paths.push(shown);
            }
        }
        self
    }

    #[must_use]
    pub fn with_details(mut self, details: impl Into<String>) -> Self {
        self.details = Some(details.into());
        self
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.details {
            Some(details) => write!(formatter, "{}: {details}", self.code.as_str()),
            None => formatter.write_str(self.code.as_str()),
        }
    }
}

impl std::error::Error for AppError {}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use strum::IntoEnumIterator;

    use super::*;

    #[test]
    fn every_code_has_the_form_ard_area_number() {
        for code in ErrorCode::iter() {
            let text = code.as_str();
            let parts: Vec<&str> = text.split('-').collect();

            assert_eq!(parts.len(), 3, "{text}");
            assert_eq!(parts[0], "ARD", "{text}");
            assert!(
                [
                    "APP", "SET", "IPC", "LOG", "PROC", "AGT", "UPD", "WIN", "FS"
                ]
                .contains(&parts[1]),
                "unknown area in {text}"
            );
            assert_eq!(parts[2].len(), 3, "{text}");
            assert!(parts[2].chars().all(|c| c.is_ascii_digit()), "{text}");
        }
    }

    #[test]
    fn codes_are_unique() {
        let codes: Vec<&str> = ErrorCode::iter().map(ErrorCode::as_str).collect();
        let unique: HashSet<&str> = codes.iter().copied().collect();

        assert_eq!(codes.len(), unique.len());
    }

    #[test]
    fn an_error_carries_its_code_a_translation_key_and_optional_details() {
        let error = AppError::new(ErrorCode::WindowsSystemMenu).with_details("handle 1 is invalid");

        assert_eq!(error.code, ErrorCode::WindowsSystemMenu);
        assert_eq!(error.message_key, "errors.ARD-WIN-001");
        assert_eq!(error.details.as_deref(), Some("handle 1 is invalid"));
    }

    #[test]
    fn an_error_names_each_path_once_as_this_computer_writes_it() {
        let folder = std::path::Path::new("data");

        let error = AppError::new(ErrorCode::ResetApp).with_paths([folder, folder]);

        assert_eq!(error.paths, [folder.display().to_string()]);
    }

    #[test]
    fn an_error_reaches_the_ui_in_the_shape_its_types_describe() {
        let error = AppError::new(ErrorCode::Unexpected);

        assert_eq!(
            serde_json::to_value(&error).unwrap(),
            serde_json::json!({ "code": "ARD-APP-001", "messageKey": "errors.ARD-APP-001", "details": null, "paths": [] })
        );
    }

    #[test]
    fn prints_its_code_so_logs_and_screenshots_match() {
        let text = AppError::new(ErrorCode::LogsFolder)
            .with_details("access denied")
            .to_string();

        assert_eq!(text, "ARD-LOG-001: access denied");
        assert_eq!(
            AppError::new(ErrorCode::LogsFolder).to_string(),
            "ARD-LOG-001"
        );
    }

    #[test]
    fn the_documented_registry_lists_exactly_the_codes_that_exist() {
        let registry = std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../docs/error-codes.md"
        ))
        .expect("docs/error-codes.md exists");
        let documented: HashSet<String> = registry
            .lines()
            .filter_map(|line| line.strip_prefix("| `"))
            .filter_map(|rest| rest.split('`').next())
            .map(str::to_owned)
            .collect();
        let defined: HashSet<String> = ErrorCode::iter()
            .map(|code| code.as_str().to_owned())
            .collect();

        assert_eq!(documented, defined);
    }
}
