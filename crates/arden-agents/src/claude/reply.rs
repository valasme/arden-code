//! What Claude Code's frames become in the session (ADR 0039): text and thinking that stream, tool
//! calls that end with what the tool answered, and errors that say what to do. A reply ends with
//! Claude Code's result.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use arden_core::error::ErrorCode;

use serde_json::Value;

use super::protocol::{Block, Frame, StreamEvent, ToolResult};
use super::{plan, question};
use crate::changes::{self, ChangeBody, Hunk, LINE_LIMIT, LineKind};
use crate::model::{FileChangeKind, Item, RewindIds, ToolStatus, TurnEvent};

/// The most characters of a tool's input shown on its line.
const INPUT_LENGTH: usize = 200;
/// The most lines, and characters, of what a tool answered that are kept.
const OUTPUT_LINES: usize = 20;
const OUTPUT_LENGTH: usize = 2000;

/// Text cut to `limit` characters, with an ellipsis when it was longer.
pub(super) fn cut(text: &str, limit: usize) -> String {
    let mut characters = text.chars();
    let mut kept: String = characters.by_ref().take(limit).collect();
    if characters.next().is_some() {
        kept.push('…');
    }
    kept
}

/// Text kept short enough to read under an item: at most `lines` lines and `length` characters,
/// with an ellipsis where it was cut.
pub(super) fn shortened(text: &str, lines: usize, length: usize) -> String {
    let all: Vec<&str> = text.lines().collect();
    let mut kept = all
        .iter()
        .take(lines)
        .copied()
        .collect::<Vec<_>>()
        .join("\n");
    if all.len() > lines {
        kept.push_str("\n…");
    }
    cut(&kept, length)
}

/// A path as the person thinks of it: relative to the project when it is inside it, in the
/// path's own spelling; anything else in full (#320).
///
/// The project's folder says how paths are compared. A Windows folder (one with a drive letter,
/// or a network share's `\\`) takes `\` and `/` between parts and their case does not matter;
/// any other compares parts exactly, with `/` only, as Linux does.
pub(super) fn relative(path: &str, folder: &Path) -> String {
    let base = folder.display().to_string();
    let windows = is_windows_folder(&base);
    let separator = |letter: char| letter == '/' || (windows && letter == '\\');
    let same = |one: &str, other: &str| {
        if windows {
            one.to_lowercase() == other.to_lowercase()
        } else {
            one == other
        }
    };
    let rooted = |text: &str| text.starts_with(separator);
    let base_parts = parts(&base, separator);
    let path_parts = parts(path, separator);
    let inside = !base_parts.is_empty()
        && rooted(&base) == rooted(path)
        && path_parts.len() >= base_parts.len()
        && base_parts
            .iter()
            .zip(&path_parts)
            .all(|((one, _), (other, _))| same(one, other));
    if !inside {
        return path.to_owned();
    }
    let end = path_parts[base_parts.len() - 1].1;
    let rest = path[end..].trim_start_matches(separator);
    if rest.is_empty() {
        ".".to_owned()
    } else {
        rest.to_owned()
    }
}

/// Whether a folder is written as Windows writes one: `C:\…` or `\\server\share\…`.
fn is_windows_folder(folder: &str) -> bool {
    let mut letters = folder.chars();
    let drive = matches!(
        (letters.next(), letters.next()),
        (Some(letter), Some(':')) if letter.is_ascii_alphabetic()
    );
    drive || folder.starts_with(r"\\")
}

/// The parts of a path, each with where it ends in the path.
fn parts(path: &str, separator: impl Fn(char) -> bool) -> Vec<(&str, usize)> {
    let mut found = Vec::new();
    let mut start = 0;
    for (at, letter) in path.char_indices() {
        if separator(letter) {
            if at > start {
                found.push((&path[start..at], at));
            }
            start = at + letter.len_utf8();
        }
    }
    if path.len() > start {
        found.push((&path[start..], path.len()));
    }
    found
}

/// What a tool was asked to do, in a line: the command, the file, the pattern, the address.
fn summary(tool: &str, input: &Value, folder: &Path) -> String {
    let field = |name: &str| input[name].as_str().map(str::to_owned);
    let line = match tool {
        "Bash" | "PowerShell" => field("command"),
        "Read" | "Write" | "Edit" | "MultiEdit" => {
            field("file_path").map(|path| relative(&path, folder))
        }
        "NotebookEdit" => field("notebook_path").map(|path| relative(&path, folder)),
        "Glob" | "Grep" => field("pattern"),
        "WebFetch" => field("url"),
        "WebSearch" => field("query"),
        "Task" | "Agent" => field("description"),
        _ => None,
    }
    .unwrap_or_else(|| match input {
        Value::Object(fields) if fields.is_empty() => String::new(),
        Value::Null => String::new(),
        other => other.to_string(),
    });
    let first = line.lines().next().unwrap_or_default();
    let shown = if first.len() < line.trim_end().len() {
        format!("{first} …")
    } else {
        first.to_owned()
    };
    cut(&shown, INPUT_LENGTH)
}

/// What a tool answered, kept short enough to read under its line.
fn output_of(result: &ToolResult) -> String {
    shortened(result.text.trim_end(), OUTPUT_LINES, OUTPUT_LENGTH)
}

/// The lines of Claude Code's `structuredPatch`, as Changes shows them, with how many it adds and
/// removes. More than [`LINE_LIMIT`] changed lines are too many to keep (ADR 0073).
fn patched(patch: &Value) -> (ChangeBody, u32, u32) {
    let (mut added, mut removed) = (0_u32, 0_u32);
    let mut hunks = Vec::new();
    for hunk in patch.as_array().into_iter().flatten() {
        let mut lines = Vec::new();
        for line in hunk["lines"].as_array().into_iter().flatten() {
            // Anything unmarked, such as "\ No newline at end of file", is not a line of the file.
            let Some(line) = line.as_str().and_then(changes::marked_line) else {
                continue;
            };
            match line.kind {
                LineKind::Added => added = added.saturating_add(1),
                LineKind::Removed => removed = removed.saturating_add(1),
                LineKind::Context | LineKind::NoNewline => {}
            }
            lines.push(line);
        }
        let number = |field: &str| hunk[field].as_u64().unwrap_or_default();
        hunks.push(Hunk {
            header: changes::hunk_header(
                (number("oldStart"), number("oldLines")),
                (number("newStart"), number("newLines")),
            ),
            lines,
        });
    }
    let body = if u64::from(added) + u64::from(removed) > u64::from(LINE_LIMIT) {
        ChangeBody::TooLarge
    } else {
        ChangeBody::Lines { hunks }
    };
    (body, added, removed)
}

/// The number of lines in a file's text.
fn line_count(text: &str) -> u32 {
    u32::try_from(text.lines().count()).unwrap_or(u32::MAX)
}

/// What a file change opens to, if anything: an edit that changed no line, such as an empty file
/// created, has nothing to show, and stays closed (ADR 0073).
fn opened(body: ChangeBody) -> Option<ChangeBody> {
    match &body {
        ChangeBody::Lines { hunks } if hunks.iter().all(|hunk| hunk.lines.is_empty()) => None,
        _ => Some(body),
    }
}

/// A file a tool created or changed: the path as it was given, how it changed, the lines added
/// and removed, and what it opens to.
struct Changed {
    path: String,
    change: FileChangeKind,
    added: u32,
    removed: u32,
    body: Option<ChangeBody>,
}

/// The file a tool created or changed, from Claude Code's own account of what it did. A notebook
/// edit has no lines to open to: Claude Code does not send what it replaced (ADR 0073).
fn file_change(tool: &str, outcome: &Value) -> Option<Changed> {
    let path = |field: &str| outcome[field].as_str().map(str::to_owned);
    match tool {
        "Write" if outcome["type"] == "create" => {
            let content = outcome["content"].as_str().unwrap_or_default();
            Some(Changed {
                path: path("filePath")?,
                change: FileChangeKind::Created,
                added: line_count(content),
                removed: 0,
                body: opened(changes::new_text(content)),
            })
        }
        "Write" | "Edit" | "MultiEdit" => {
            let (body, added, removed) = patched(&outcome["structuredPatch"]);
            Some(Changed {
                path: path("filePath")?,
                change: FileChangeKind::Modified,
                added,
                removed,
                body: opened(body),
            })
        }
        "NotebookEdit" if outcome["error"].is_null() => {
            let added = if outcome["edit_mode"] == "delete" {
                0
            } else {
                line_count(outcome["new_source"].as_str().unwrap_or_default())
            };
            Some(Changed {
                path: path("notebook_path")?,
                change: FileChangeKind::Modified,
                added,
                removed: 0,
                body: None,
            })
        }
        _ => None,
    }
}

/// The reply to one message, as its frames arrive.
pub struct Reply {
    turn_id: String,
    folder: PathBuf,
    /// The message that is streaming.
    message: String,
    /// The item each streamed block became, by message and position.
    streamed: HashMap<(String, u64), String>,
    /// How many blocks of each message have arrived complete.
    delivered: HashMap<String, u64>,
    /// The item of each tool call and the tool's name, by Claude's id for it.
    tools: HashMap<String, (String, String)>,
    /// Claude's ids for the tool calls that have not answered yet.
    running_tools: HashSet<String>,
    /// Whether an error is shown already, so the result does not show a second one.
    failed: bool,
    ended: bool,
    /// The ids a rewind needs, as far as they have come (ADR 0071).
    ids: RewindIds,
    /// Whether it is a turn Claude Code started by itself, which has no message (ADR 0077).
    by_itself: bool,
}

/// The code for an error Claude Code reports with a message.
pub(super) fn code_for(kind: &str) -> ErrorCode {
    if kind == "authentication_failed" {
        ErrorCode::ClaudeSignedOut
    } else {
        ErrorCode::ClaudeCouldNotAnswer
    }
}

impl Reply {
    pub fn new(turn_id: &str, folder: &Path) -> Self {
        Self {
            turn_id: turn_id.to_owned(),
            folder: folder.to_path_buf(),
            message: String::new(),
            streamed: HashMap::new(),
            delivered: HashMap::new(),
            tools: HashMap::new(),
            running_tools: HashSet::new(),
            failed: false,
            ended: false,
            ids: RewindIds::default(),
            by_itself: false,
        }
    }

    /// A turn Claude Code started by itself, with no message (ADR 0077): it cannot be rewound to,
    /// but its last assistant entry is kept, for a rewind to a later turn to resume at.
    pub fn by_itself(turn_id: &str, folder: &Path) -> Self {
        Self {
            by_itself: true,
            ..Self::new(turn_id, folder)
        }
    }

    /// Whether a tool call has not answered yet: a tool can run for a long time without Claude
    /// Code saying anything.
    pub fn tool_running(&self) -> bool {
        !self.running_tools.is_empty()
    }

    /// Whether Claude Code said the reply is over.
    pub fn ended(&self) -> bool {
        self.ended
    }

    /// The ids a rewind needs, each time one comes, once the message's own is known: the turn
    /// can be rewound to from then on (ADR 0071). Each assistant entry is the reply's last so far,
    /// so a reply stopped at any point keeps the last one Arden Code saw. A turn Claude Code
    /// started by itself keeps its entries without a message.
    fn rewindable(&self) -> Option<TurnEvent> {
        (self.ids.message.is_some() || self.by_itself).then(|| TurnEvent::Rewindable {
            turn_id: self.turn_id.clone(),
            ids: self.ids.clone(),
        })
    }

    fn added(&self, item: Item) -> TurnEvent {
        TurnEvent::ItemAdded {
            turn_id: self.turn_id.clone(),
            item,
        }
    }

    fn block_id(&self, message: &str, index: u64) -> String {
        format!("{}-{message}-{index}", self.turn_id)
    }

    /// The item of a tool call, the same however often it is seen.
    fn tool_item(&mut self, tool_use_id: &str, name: &str) -> String {
        let id = format!("{}-{tool_use_id}", self.turn_id);
        if self
            .tools
            .insert(tool_use_id.to_owned(), (id.clone(), name.to_owned()))
            .is_none()
        {
            self.running_tools.insert(tool_use_id.to_owned());
        }
        id
    }

    /// What tools answered: each tool call ends, and a file a tool created or changed follows its
    /// tool call.
    fn on_tool_results(
        &mut self,
        results: &[ToolResult],
        outcome: Option<&Value>,
    ) -> Vec<TurnEvent> {
        let mut events = Vec::new();
        for result in results {
            self.running_tools.remove(&result.tool_use_id);
            let Some((item_id, name)) = self.tools.get(&result.tool_use_id) else {
                continue;
            };
            events.push(TurnEvent::ToolCallEnded {
                turn_id: self.turn_id.clone(),
                item_id: item_id.clone(),
                status: if result.is_error {
                    ToolStatus::Failed
                } else {
                    ToolStatus::Done
                },
                output: Some(output_of(result)),
            });
            // Claude Code's account belongs to the one tool a frame answers.
            let changed = match outcome {
                Some(outcome) if !result.is_error && results.len() == 1 => {
                    file_change(name, outcome)
                }
                _ => None,
            };
            if let Some(changed) = changed {
                events.push(self.added(Item::FileChange {
                    id: format!("{item_id}-file"),
                    path: relative(&changed.path, &self.folder),
                    change: changed.change,
                    added: changed.added,
                    removed: changed.removed,
                    body: changed.body,
                }));
            }
        }
        events
    }

    fn tool_call(&self, id: String, name: &str, input: String) -> TurnEvent {
        self.added(Item::ToolCall {
            id,
            name: name.to_owned(),
            input,
            status: ToolStatus::Running,
            output: None,
        })
    }

    fn error(&mut self, message: String, code: ErrorCode) -> TurnEvent {
        self.failed = true;
        self.added(Item::Error {
            id: format!("{}-error", self.turn_id),
            message,
            code: Some(code),
        })
    }

    fn on_stream(&mut self, event: &StreamEvent) -> Vec<TurnEvent> {
        match event {
            StreamEvent::MessageStart { message_id } => {
                self.message.clone_from(message_id);
                Vec::new()
            }
            StreamEvent::BlockStart { index, block } => {
                let id = self.block_id(&self.message, *index);
                let item = match block {
                    Block::Text(text) => Item::Text {
                        id: id.clone(),
                        text: text.clone(),
                    },
                    Block::Thinking(text) => Item::Thinking {
                        id: id.clone(),
                        text: text.clone(),
                    },
                    // The card shows the questions or the plan in place of their tool call.
                    Block::ToolUse { name, .. } if name == question::TOOL || name == plan::TOOL => {
                        return Vec::new();
                    }
                    Block::ToolUse {
                        id: tool_use_id,
                        name,
                        ..
                    } => {
                        let item_id = self.tool_item(tool_use_id, name);
                        self.streamed
                            .insert((self.message.clone(), *index), item_id.clone());
                        return vec![self.tool_call(item_id, name, String::new())];
                    }
                    Block::Other => return Vec::new(),
                };
                self.streamed.insert((self.message.clone(), *index), id);
                vec![self.added(item)]
            }
            StreamEvent::TextDelta { index, text } | StreamEvent::ThinkingDelta { index, text } => {
                self.streamed
                    .get(&(self.message.clone(), *index))
                    .map(|item_id| TurnEvent::TextDelta {
                        turn_id: self.turn_id.clone(),
                        item_id: item_id.clone(),
                        text: text.clone(),
                    })
                    .into_iter()
                    .collect()
            }
            StreamEvent::Other => Vec::new(),
        }
    }

    /// A complete message, or some of its blocks: each settles the item it streamed into, or
    /// makes it when nothing streamed.
    fn on_assistant(
        &mut self,
        message_id: &str,
        blocks: &[Block],
        error: Option<&str>,
    ) -> Vec<TurnEvent> {
        if let Some(kind) = error {
            let said: Vec<&str> = blocks
                .iter()
                .filter_map(|block| match block {
                    Block::Text(text) => Some(text.as_str()),
                    _ => None,
                })
                .collect();
            return vec![self.error(said.join("\n"), code_for(kind))];
        }
        let mut events = Vec::new();
        for block in blocks {
            let delivered = self.delivered.entry(message_id.to_owned()).or_default();
            let index = *delivered;
            *delivered += 1;
            let streamed = self.streamed.get(&(message_id.to_owned(), index)).cloned();
            let id = streamed
                .clone()
                .unwrap_or_else(|| self.block_id(message_id, index));
            let item = match block {
                Block::Text(text) if streamed.is_some() || !text.is_empty() => Item::Text {
                    id,
                    text: text.clone(),
                },
                Block::Thinking(text) if streamed.is_some() || !text.is_empty() => Item::Thinking {
                    id,
                    text: text.clone(),
                },
                Block::ToolUse { name, .. } if name == question::TOOL || name == plan::TOOL => {
                    continue;
                }
                Block::ToolUse {
                    id: tool_use_id,
                    name,
                    input,
                } => {
                    let item_id = self.tool_item(tool_use_id, name);
                    let line = summary(name, input, &self.folder);
                    events.push(self.tool_call(item_id, name, line));
                    continue;
                }
                _ => continue,
            };
            events.push(self.added(item));
        }
        events
    }

    /// What a frame changes in the reply.
    pub fn on(&mut self, frame: &Frame) -> Vec<TurnEvent> {
        match frame {
            Frame::Stream {
                event,
                subagent: false,
            } => self.on_stream(event),
            Frame::Assistant {
                message_id,
                blocks,
                error,
                subagent: false,
                entry_id,
            } => {
                // The id is kept before what the entry shows, so a reply stopped once it shows has
                // kept it.
                let mut events = Vec::new();
                if entry_id.is_some() {
                    self.ids.last_entry.clone_from(entry_id);
                    events.extend(self.rewindable());
                }
                events.extend(self.on_assistant(message_id, blocks, error.as_deref()));
                events
            }
            Frame::UserMessage { id } if !id.is_empty() => {
                self.ids.message = Some(id.clone());
                self.rewindable().into_iter().collect()
            }
            Frame::ToolResults {
                results,
                outcome,
                subagent: false,
            } => self.on_tool_results(results, outcome.as_ref()),
            Frame::Result { is_error, text, .. } => {
                self.ended = true;
                let turn_id = self.turn_id.clone();
                if !*is_error {
                    return vec![TurnEvent::Finished { turn_id }];
                }
                let mut events = Vec::new();
                if !self.failed {
                    events.push(self.error(
                        text.clone().unwrap_or_default(),
                        ErrorCode::ClaudeCouldNotAnswer,
                    ));
                }
                events.push(TurnEvent::Failed { turn_id });
                events
            }
            _ => Vec::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::relative;

    #[test]
    fn a_linux_path_is_inside_the_project_only_when_every_part_is_spelled_the_same() {
        let folder = Path::new("/home/me/Project");

        assert_eq!(
            relative("/home/me/Project/src/Main.rs", folder),
            "src/Main.rs"
        );
        assert_eq!(relative("/home/me/Project", folder), ".");
        assert_eq!(relative("/home/me/Project/", folder), ".");
        // Linux tells these apart: they are other folders, shown in full (#320, F-276).
        assert_eq!(
            relative("/home/me/project/src/main.rs", folder),
            "/home/me/project/src/main.rs"
        );
        assert_eq!(
            relative("/home/me/Project2/notes.md", folder),
            "/home/me/Project2/notes.md"
        );
        assert_eq!(
            relative(r"/home/me/Project\evil/notes.md", folder),
            r"/home/me/Project\evil/notes.md"
        );
        assert_eq!(relative("src/main.rs", folder), "src/main.rs");
    }

    #[test]
    fn a_windows_path_is_inside_the_project_whatever_its_case_and_slashes_on_its_own_drive() {
        let folder = Path::new(r"C:\Projects\Demo");

        assert_eq!(
            relative(r"c:/projects/demo/src/Main.rs", folder),
            "src/Main.rs"
        );
        assert_eq!(
            relative(r"C:\Projects\Demo\src\main.rs", folder),
            r"src\main.rs"
        );
        assert_eq!(relative(r"C:\Projects\Demo", folder), ".");
        assert_eq!(
            relative(r"D:\Projects\Demo\src\main.rs", folder),
            r"D:\Projects\Demo\src\main.rs"
        );
        assert_eq!(
            relative(r"C:\Projects\Demo2\notes.md", folder),
            r"C:\Projects\Demo2\notes.md"
        );
    }
}
