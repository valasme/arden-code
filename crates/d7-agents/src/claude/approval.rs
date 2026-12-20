//! An approval request, as Claude Code's `can_use_tool` asks it (ADR 0039): what Claude wants to do,
//! in Arden Code's words, the details to decide by, and the rule Claude Code suggests remembering.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::protocol::Permission;
use super::reply::relative;
use crate::folders;
use crate::model::{ApprovalAction, ApprovalState, Item};

/// Why Claude Code asks about a path outside the session's folders (ADR 0078).
const OUTSIDE_THE_FOLDERS: &str = "workingDir";

/// The most lines, and characters, of the details shown with a request.
const DETAIL_LINES: usize = 40;
const DETAIL_LENGTH: usize = 4000;

/// Details cut to what fits on the card: the first lines, and a line that marks the rest left
/// out. Only the lines shown are read and formatted, so a large edit costs no more than a small
/// one (#292).
fn preview<L: AsRef<str>>(lines: impl IntoIterator<Item = L>) -> String {
    let mut lines = lines.into_iter();
    let mut kept = lines
        .by_ref()
        .take(DETAIL_LINES)
        .map(|line| line.as_ref().to_owned())
        .collect::<Vec<_>>()
        .join("\n");
    if lines.next().is_some() {
        kept.push_str("\n…");
    }
    super::reply::cut(&kept, DETAIL_LENGTH)
}

/// Text cut to what fits on the card.
fn shortened(text: &str) -> String {
    preview(text.lines())
}

/// An edit as lines taken out and lines put in, made as they are read.
fn change<'a>(old: &'a str, new: &'a str) -> impl Iterator<Item = String> + 'a {
    old.lines()
        .map(|line| format!("- {line}"))
        .chain(new.lines().map(|line| format!("+ {line}")))
}

/// What Claude wants to do, the line that says it, and the details.
fn describe(permission: &Permission, folder: &Path) -> (ApprovalAction, String, Option<String>) {
    let input = &permission.input;
    let text = |name: &str| input[name].as_str().unwrap_or_default();
    let field = |name: &str| text(name).to_owned();
    let path = |name: &str| relative(text(name), folder);
    match permission.tool.as_str() {
        "Bash" | "PowerShell" => (
            ApprovalAction::RunCommand,
            field("command"),
            input["description"].as_str().map(str::to_owned),
        ),
        "Edit" => (
            ApprovalAction::EditFile,
            path("file_path"),
            Some(preview(change(text("old_string"), text("new_string")))),
        ),
        "MultiEdit" => {
            let changes = input["edits"]
                .as_array()
                .into_iter()
                .flatten()
                .flat_map(|edit| {
                    change(
                        edit["old_string"].as_str().unwrap_or_default(),
                        edit["new_string"].as_str().unwrap_or_default(),
                    )
                });
            (
                ApprovalAction::EditFile,
                path("file_path"),
                Some(preview(changes)),
            )
        }
        "Write" => {
            let target = folder.join(text("file_path"));
            let action = if target.exists() {
                ApprovalAction::EditFile
            } else {
                ApprovalAction::CreateFile
            };
            (action, path("file_path"), Some(shortened(text("content"))))
        }
        "NotebookEdit" => (
            ApprovalAction::EditFile,
            path("notebook_path"),
            Some(shortened(text("new_source"))),
        ),
        "WebFetch" => (
            ApprovalAction::OpenPage,
            field("url"),
            input["prompt"].as_str().map(str::to_owned),
        ),
        "WebSearch" => (ApprovalAction::SearchWeb, field("query"), None),
        tool => {
            let detail = match input {
                Value::Object(fields) if fields.is_empty() => None,
                Value::Null => None,
                other => serde_json::to_string_pretty(other)
                    .ok()
                    .map(|text| shortened(&text)),
            };
            (ApprovalAction::UseTool, tool.to_owned(), detail)
        }
    }
}

/// The rule Claude Code suggests remembering, in a line such as `Bash(npm test:*)`, with the
/// suggestion to hand back when the person always allows.
pub fn rule_of(suggestions: &[Value]) -> Option<(String, Value)> {
    let suggestion = suggestions
        .iter()
        .find(|suggestion| suggestion["type"] == "addRules" && suggestion["behavior"] == "allow")?;
    let rules: Vec<String> = suggestion["rules"]
        .as_array()?
        .iter()
        .filter_map(|rule| {
            let tool = rule["toolName"].as_str()?;
            Some(match rule["ruleContent"].as_str() {
                Some(content) if !content.is_empty() => format!("{tool}({content})"),
                _ => tool.to_owned(),
            })
        })
        .collect();
    (!rules.is_empty()).then(|| (rules.join(", "), suggestion.clone()))
}

/// The folder to add when the person allows and adds it (ADR 0078): only for a path outside the
/// session's folders, the nearest folder that is there and holds the path the tool names.
fn folder_to_add(permission: &Permission, project: &Path) -> Option<PathBuf> {
    if permission.reason.as_deref() != Some(OUTSIDE_THE_FOLDERS) {
        return None;
    }
    let input = &permission.input;
    let path = ["file_path", "notebook_path", "path"]
        .iter()
        .find_map(|name| input[*name].as_str())?;
    folders::holding(path, project)
}

/// The approval request for a permission Claude Code asks for, waiting for the person.
pub fn item(turn_id: &str, request_id: &str, permission: &Permission, folder: &Path) -> Item {
    let (action, subject, detail) = describe(permission, folder);
    Item::Approval {
        id: format!("{turn_id}-approval-{request_id}"),
        tool_call_id: permission
            .tool_use_id
            .as_ref()
            .map(|id| format!("{turn_id}-{id}")),
        action,
        subject,
        detail,
        rule: rule_of(&permission.suggestions).map(|(rule, _)| rule),
        folder: folder_to_add(permission, folder).map(|added| added.display().to_string()),
        state: ApprovalState::Waiting,
    }
}

/// The same request, in another state.
pub fn with_state(item: &Item, state: ApprovalState) -> Item {
    let mut changed = item.clone();
    if let Item::Approval { state: was, .. } = &mut changed {
        *was = state;
    }
    changed
}
