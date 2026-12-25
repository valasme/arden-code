//! The frames Arden Code and Claude Code exchange on `claude`'s input and output (ADR 0038). Each
//! line is one JSON object. Only what the driver uses is read: a frame or a field it does not know
//! is skipped, so a newer Claude Code keeps working.

use serde_json::{Value, json};

use super::catalog::{SlashCommand, commands_in};

/// A frame from Claude Code, as far as the driver cares.
#[derive(Debug, Clone, PartialEq)]
pub enum Frame {
    /// The session started (`system` / `init`), under this conversation id. It lists the commands
    /// that only make sense in a terminal.
    Init {
        session_id: String,
        terminal_commands: Vec<String>,
    },
    /// The slash commands, again, whole, because they changed (`system` / `commands_changed`).
    CommandsChanged { commands: Vec<SlashCommand> },
    /// A piece of a message while it streams (`stream_event`). A subagent's pieces are marked.
    Stream { event: StreamEvent, subagent: bool },
    /// A complete message from Claude, or some of its blocks (`assistant`). Claude Code puts an
    /// error here when it could not answer, such as when it is signed out.
    Assistant {
        message_id: String,
        blocks: Vec<Block>,
        error: Option<String>,
        subagent: bool,
        /// The entry's id in the agent conversation (`uuid`), which a rewind resumes at
        /// (ADR 0071).
        entry_id: Option<String>,
    },
    /// The person's message, sent back with its id (`user` with `isReplay`), because Claude Code
    /// was started with `--replay-user-messages`. A rewind takes the id (ADR 0071).
    UserMessage { id: String },
    /// What tools answered (`user`), with Claude Code's own account of the outcome when it gives
    /// one, such as the patch of an edit.
    ToolResults {
        results: Vec<ToolResult>,
        outcome: Option<Value>,
        subagent: bool,
    },
    /// The end of a turn (`result`).
    Result {
        is_error: bool,
        text: Option<String>,
        /// Whether it ends a turn Claude Code started by itself, for background work that
        /// finished (`origin` `task-notification`): never a reply's (ADR 0077).
        by_itself: bool,
    },
    /// Claude Code asks Arden Code something and waits for the answer (`control_request`).
    Request { id: String, request: Request },
    /// Claude Code's answer to a request of Arden Code's (`control_response`), with what it
    /// answered: the commands and models, for `initialize`.
    Response {
        id: String,
        error: Option<String>,
        answer: Value,
    },
    /// Claude Code no longer waits for the answer to one of its requests.
    Cancel { id: String },
    /// Claude Code left the conversation for a new one, as when a plan is accepted with its context
    /// cleared (`conversation_reset`).
    ConversationReset { new_id: String },
    /// What Claude Code learned about the person's usage limits during a turn
    /// (`rate_limit_event`): its `rate_limit_info`, as it was sent (ADR 0043).
    RateLimit(Value),
    /// Claude Code says what state it is in (`system`, `status`): the permission mode it applies,
    /// by Claude Code's own name, after every change of it (ADR 0044).
    Status { permission_mode: Option<String> },
    /// Claude Code started a task (`system`, `task_started`): background work, or a command that
    /// runs in the foreground, which it marks `is_backgrounded: false` (ADR 0077).
    TaskStarted {
        task_id: String,
        foreground: bool,
        /// Claude Code's `task_type`, such as `local_bash`.
        task_type: Option<String>,
        description: String,
    },
    /// A task changed (`system`, `task_updated`): whether it now runs in the background, when it
    /// moved, and whether it ended (ADR 0077).
    TaskUpdated {
        task_id: String,
        backgrounded: Option<bool>,
        ended: bool,
    },
    /// A task ended (`system`, `task_notification`), with a line that sums it up and Claude Code's
    /// `status`, and whether it was Claude Code's own ambient work (ADR 0077).
    TaskNotification {
        task_id: String,
        summary: String,
        status: Option<String>,
        ambient: bool,
    },
    /// The whole set of tasks running in the background (`system`, `background_tasks_changed`),
    /// to replace the one before (ADR 0077).
    BackgroundTasksChanged { tasks: Vec<ListedTask> },
    /// Background work that finished, handed to Claude inside a reply as a message (`user` with
    /// `isReplay` and the `task-notification` origin): not the person's, so never the one a rewind
    /// goes back before (ADR 0077).
    NotificationReplayed,
    /// A frame the driver does not use.
    Other,
}

/// One event of a message as it streams: a part of the Messages API's streaming events.
#[derive(Debug, Clone, PartialEq)]
pub enum StreamEvent {
    MessageStart { message_id: String },
    BlockStart { index: u64, block: Block },
    TextDelta { index: u64, text: String },
    ThinkingDelta { index: u64, text: String },
    Other,
}

/// A block of a message.
#[derive(Debug, Clone, PartialEq)]
pub enum Block {
    Text(String),
    Thinking(String),
    ToolUse {
        id: String,
        name: String,
        input: Value,
    },
    Other,
}

/// A task as `background_tasks_changed` lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListedTask {
    pub task_id: String,
    pub task_type: Option<String>,
    pub description: String,
    /// Whether it is work Claude Code does for itself.
    pub ambient: bool,
}

/// What a tool answered.
#[derive(Debug, Clone, PartialEq)]
pub struct ToolResult {
    pub tool_use_id: String,
    /// Its text, without images.
    pub text: String,
    pub is_error: bool,
}

/// What Claude Code asks.
#[derive(Debug, Clone, PartialEq)]
pub enum Request {
    /// Whether a tool may run. For `AskUserQuestion`, the input holds questions for the person.
    CanUseTool(Permission),
    /// A request the driver does not serve, by its subtype.
    Other(String),
}

/// A tool Claude wants to use, waiting for the person's answer.
#[derive(Debug, Clone, PartialEq)]
pub struct Permission {
    pub tool: String,
    pub input: Value,
    pub tool_use_id: Option<String>,
    /// Rules Claude Code suggests, so that the same kind of call is not asked about again.
    pub suggestions: Vec<Value>,
    /// Why Claude Code asks, such as `workingDir` for a path outside the session's folders.
    pub reason: Option<String>,
}

fn text_of(value: &Value) -> Option<String> {
    value.as_str().map(str::to_owned)
}

fn listed_task(task: &Value) -> ListedTask {
    ListedTask {
        task_id: text_of(&task["task_id"]).unwrap_or_default(),
        task_type: text_of(&task["task_type"]),
        description: text_of(&task["description"]).unwrap_or_default(),
        ambient: task["ambient"] == true,
    }
}

/// Whether Claude Code sent a frame for background work that finished, not for the person's
/// message (ADR 0077).
fn by_notification(frame: &Value) -> bool {
    frame["origin"]["kind"] == "task-notification"
}

fn subagent(frame: &Value) -> bool {
    frame["parent_tool_use_id"].is_string()
}

fn block(value: &Value) -> Block {
    match value["type"].as_str() {
        Some("text") => Block::Text(text_of(&value["text"]).unwrap_or_default()),
        Some("thinking") => Block::Thinking(text_of(&value["thinking"]).unwrap_or_default()),
        Some("tool_use") => Block::ToolUse {
            id: text_of(&value["id"]).unwrap_or_default(),
            name: text_of(&value["name"]).unwrap_or_default(),
            input: value["input"].clone(),
        },
        _ => Block::Other,
    }
}

fn stream_event(event: &Value) -> StreamEvent {
    let index = event["index"].as_u64().unwrap_or_default();
    match event["type"].as_str() {
        Some("message_start") => StreamEvent::MessageStart {
            message_id: text_of(&event["message"]["id"]).unwrap_or_default(),
        },
        Some("content_block_start") => StreamEvent::BlockStart {
            index,
            block: block(&event["content_block"]),
        },
        Some("content_block_delta") => {
            let delta = &event["delta"];
            match delta["type"].as_str() {
                Some("text_delta") => StreamEvent::TextDelta {
                    index,
                    text: text_of(&delta["text"]).unwrap_or_default(),
                },
                Some("thinking_delta") => StreamEvent::ThinkingDelta {
                    index,
                    text: text_of(&delta["thinking"]).unwrap_or_default(),
                },
                _ => StreamEvent::Other,
            }
        }
        _ => StreamEvent::Other,
    }
}

/// The text of a tool's result: a string, or the text blocks of a list.
fn result_text(content: &Value) -> String {
    match content {
        Value::String(text) => text.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter(|block| block["type"] == "text")
            .filter_map(|block| block["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

fn tool_results(frame: &Value) -> Frame {
    let results = frame["message"]["content"]
        .as_array()
        .map(|blocks| {
            blocks
                .iter()
                .filter(|block| block["type"] == "tool_result")
                .map(|block| ToolResult {
                    tool_use_id: text_of(&block["tool_use_id"]).unwrap_or_default(),
                    text: result_text(&block["content"]),
                    is_error: block["is_error"].as_bool().unwrap_or(false),
                })
                .collect()
        })
        .unwrap_or_default();
    let outcome = &frame["tool_use_result"];
    Frame::ToolResults {
        results,
        outcome: (!outcome.is_null()).then(|| outcome.clone()),
        subagent: subagent(frame),
    }
}

fn request(frame: &Value) -> Frame {
    let id = text_of(&frame["request_id"]).unwrap_or_default();
    let asked = &frame["request"];
    let subtype = text_of(&asked["subtype"]).unwrap_or_default();
    let request = if subtype == "can_use_tool" {
        Request::CanUseTool(Permission {
            tool: text_of(&asked["tool_name"]).unwrap_or_default(),
            input: asked["input"].clone(),
            tool_use_id: text_of(&asked["tool_use_id"]),
            suggestions: asked["permission_suggestions"]
                .as_array()
                .cloned()
                .unwrap_or_default(),
            reason: text_of(&asked["decision_reason_type"]),
        })
    } else {
        Request::Other(subtype)
    };
    Frame::Request { id, request }
}

/// What Claude Code says when it ends a turn. It is a success only when it says so both ways: not
/// an error, with the `success` subtype. One that says neither, or has a subtype Arden Code does
/// not know, ends the turn as failed, saying so.
fn result(frame: &Value) -> Frame {
    let flagged = frame["is_error"].as_bool();
    let subtype = frame["subtype"].as_str();
    let known = subtype.is_some_and(|subtype| subtype == "success" || subtype.starts_with("error"));
    let malformed = flagged.is_none() || !known;
    if malformed {
        tracing::warn!(
            ?subtype,
            "Claude Code ended a turn with a result that could not be read"
        );
    }
    let text = text_of(&frame["result"]);
    Frame::Result {
        is_error: malformed
            || flagged == Some(true)
            || subtype.is_some_and(|subtype| subtype.starts_with("error")),
        text: if malformed && text.as_deref().is_none_or(str::is_empty) {
            Some(MALFORMED_RESULT.to_owned())
        } else {
            text
        },
        by_itself: by_notification(frame),
    }
}

/// What the person is told of a turn whose result could not be read.
const MALFORMED_RESULT: &str =
    "Claude Code ended the reply with a result Arden Code could not read.";

/// The error in Claude Code's answer to a request: none for `success`, its words for `error`, and
/// one saying so for an answer of another kind.
fn response_error(response: &Value) -> Option<String> {
    match response["subtype"].as_str() {
        Some("success") => None,
        Some("error") => Some(text_of(&response["error"]).unwrap_or_default()),
        subtype => {
            tracing::warn!(
                ?subtype,
                "Claude Code answered a request in a way that could not be read"
            );
            Some("Claude Code answered in a way Arden Code could not read".to_owned())
        }
    }
}

/// Reads one line from Claude Code. Answers nothing for a line that is not a JSON object.
#[must_use]
pub fn parse(line: &str) -> Option<Frame> {
    let frame: Value = serde_json::from_str(line).ok()?;
    if !frame.is_object() {
        return None;
    }
    Some(match frame["type"].as_str() {
        Some("system") if frame["subtype"] == "init" => Frame::Init {
            session_id: text_of(&frame["session_id"]).unwrap_or_default(),
            terminal_commands: frame["terminal_slash_commands"]
                .as_array()
                .map(|names| names.iter().filter_map(text_of).collect())
                .unwrap_or_default(),
        },
        Some("system") if frame["subtype"] == "commands_changed" => Frame::CommandsChanged {
            commands: commands_in(&frame["commands"]),
        },
        Some("system") if frame["subtype"] == "status" => Frame::Status {
            permission_mode: text_of(&frame["permissionMode"]),
        },
        Some("system") if frame["subtype"] == "task_started" => Frame::TaskStarted {
            task_id: text_of(&frame["task_id"]).unwrap_or_default(),
            foreground: frame["is_backgrounded"] == false,
            task_type: text_of(&frame["task_type"]),
            description: text_of(&frame["description"]).unwrap_or_default(),
        },
        // The changes come in a `patch`, as Claude Code documents them.
        Some("system") if frame["subtype"] == "task_updated" => Frame::TaskUpdated {
            task_id: text_of(&frame["task_id"]).unwrap_or_default(),
            backgrounded: frame["patch"]["is_backgrounded"].as_bool(),
            ended: matches!(
                frame["patch"]["status"].as_str(),
                Some("completed" | "failed" | "killed")
            ),
        },
        Some("system") if frame["subtype"] == "task_notification" => Frame::TaskNotification {
            task_id: text_of(&frame["task_id"]).unwrap_or_default(),
            summary: text_of(&frame["summary"]).unwrap_or_default(),
            status: text_of(&frame["status"]),
            ambient: frame["ambient"] == true,
        },
        Some("system") if frame["subtype"] == "background_tasks_changed" => {
            Frame::BackgroundTasksChanged {
                tasks: frame["tasks"]
                    .as_array()
                    .map(|tasks| tasks.iter().map(listed_task).collect())
                    .unwrap_or_default(),
            }
        }
        Some("stream_event") => Frame::Stream {
            event: stream_event(&frame["event"]),
            subagent: subagent(&frame),
        },
        Some("assistant") => Frame::Assistant {
            message_id: text_of(&frame["message"]["id"]).unwrap_or_default(),
            blocks: frame["message"]["content"]
                .as_array()
                .map(|blocks| blocks.iter().map(block).collect())
                .unwrap_or_default(),
            error: text_of(&frame["error"]),
            subagent: subagent(&frame),
            entry_id: text_of(&frame["uuid"]),
        },
        Some("user") if frame["isReplay"] == true && by_notification(&frame) => {
            Frame::NotificationReplayed
        }
        Some("user") if frame["isReplay"] == true && !subagent(&frame) => Frame::UserMessage {
            id: text_of(&frame["uuid"]).unwrap_or_default(),
        },
        Some("user") => tool_results(&frame),
        Some("result") => result(&frame),
        Some("control_request") => request(&frame),
        Some("control_response") => {
            let response = &frame["response"];
            Frame::Response {
                id: text_of(&response["request_id"]).unwrap_or_default(),
                error: response_error(response),
                answer: response["response"].clone(),
            }
        }
        Some("conversation_reset") => Frame::ConversationReset {
            new_id: text_of(&frame["new_conversation_id"]).unwrap_or_default(),
        },
        Some("rate_limit_event") => Frame::RateLimit(frame["rate_limit_info"].clone()),
        Some("control_cancel_request") => Frame::Cancel {
            id: text_of(&frame["request_id"]).unwrap_or_default(),
        },
        _ => Frame::Other,
    })
}

fn control_request(id: &str, request: &Value) -> String {
    json!({ "type": "control_request", "request_id": id, "request": request }).to_string()
}

fn control_response(id: &str, response: &Value) -> String {
    json!({
        "type": "control_response",
        "response": { "subtype": "success", "request_id": id, "response": response }
    })
    .to_string()
}

/// The first request: Arden Code is ready to talk. It registers no hooks of its own.
#[must_use]
pub fn initialize(id: &str) -> String {
    control_request(id, &json!({ "subtype": "initialize", "hooks": null }))
}

/// The first request of a side question's Claude Code (ADR 0075): Arden Code is ready to talk, and
/// `hook` is to be asked before every tool, which it denies.
#[must_use]
pub fn initialize_without_tools(id: &str, hook: &str) -> String {
    control_request(
        id,
        &json!({
            "subtype": "initialize",
            "hooks": { "PreToolUse": [{ "matcher": null, "hookCallbackIds": [hook] }] }
        }),
    )
}

/// Answers a `PreToolUse` hook's request: the tool may not run, for `reason`, which Claude is
/// told.
#[must_use]
pub fn deny_by_hook(id: &str, reason: &str) -> String {
    control_response(
        id,
        &json!({
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "deny",
                "permissionDecisionReason": reason
            }
        }),
    )
}

/// Asks for the person's usage limits, without the scan of local transcripts that only `/usage`
/// shows (ADR 0043).
#[must_use]
pub fn get_usage(id: &str) -> String {
    control_request(
        id,
        &json!({ "subtype": "get_usage", "skip_behaviors": true }),
    )
}

/// Asks Claude Code to load its plugins again from disk, after a change, unless that would cost
/// the conversation's prompt cache: then it holds the reload and says so (ADR 0053).
#[must_use]
pub fn reload_plugins(id: &str) -> String {
    control_request(
        id,
        &json!({ "subtype": "reload_plugins", "hold_on_cache_impact": true }),
    )
}

/// Asks Claude Code to load its skills again from disk, after a change to `skillOverrides`, which
/// it also applies by itself (ADR 0079). It answers with its skills; its `commands_changed`
/// brings the slash commands.
#[must_use]
pub fn reload_skills(id: &str) -> String {
    control_request(id, &json!({ "subtype": "reload_skills" }))
}

/// Asks Claude Code to name a session from what the person asked, as Claude's own apps name theirs
/// (ADR 0050). The name is not kept in Claude Code's conversation: Arden Code keeps it.
#[must_use]
pub fn generate_session_title(id: &str, prompt: &str) -> String {
    // A plugin command names the skill, its arguments say what the session is about.
    let description = prompt
        .trim_start()
        .strip_prefix('/')
        .and_then(|command| command.split_once(char::is_whitespace))
        .filter(|(name, words)| !name.is_empty() && !name.contains('/') && !words.trim().is_empty())
        .map_or(prompt, |(_, words)| words.trim());

    control_request(
        id,
        &json!({ "subtype": "generate_session_title", "description": description, "persist": false }),
    )
}

/// Asks how full the context window is, answered from Claude Code's own figures with no call to
/// the model (ADR 0044).
#[must_use]
pub fn get_context_usage(id: &str) -> String {
    control_request(
        id,
        &json!({ "subtype": "get_context_usage", "detail": "summary" }),
    )
}

/// Changes the permission mode Claude Code applies, at once, by Claude Code's own name for it
/// (ADR 0044).
#[must_use]
pub fn set_permission_mode(id: &str, mode: &str) -> String {
    control_request(
        id,
        &json!({ "subtype": "set_permission_mode", "mode": mode }),
    )
}

/// Asks Claude Code to rewind the files its file tools changed since one of the person's messages,
/// by the message's id, or in a dry run only to say what would change (ADR 0071).
#[must_use]
pub fn rewind_files(id: &str, user_message_id: &str, dry_run: bool) -> String {
    let mut request = json!({ "subtype": "rewind_files", "user_message_id": user_message_id });
    if dry_run {
        request["dry_run"] = json!(true);
    }
    control_request(id, &request)
}

/// Stops the turn that is running.
#[must_use]
pub fn interrupt(id: &str) -> String {
    control_request(id, &json!({ "subtype": "interrupt" }))
}

/// Stops one task, such as a command running in the background, by its id: the Agent SDK's
/// documented `stopTask` (ADR 0077).
#[must_use]
pub fn stop_task(id: &str, task_id: &str) -> String {
    control_request(id, &json!({ "subtype": "stop_task", "task_id": task_id }))
}

/// The person's message. It waits for any turn running, such as one Claude Code started by
/// itself when background work finished, and gets a turn of its own: sent without `later`, it
/// would be answered inside that turn, with no `result` of its own (ADR 0077).
#[must_use]
pub fn user_message(text: &str) -> String {
    json!({
        "type": "user",
        "message": { "role": "user", "content": text },
        "parent_tool_use_id": null,
        "session_id": "",
        "priority": "later"
    })
    .to_string()
}

/// Lets a tool run with the input Claude asked for, and hands back the rules to remember, if any.
#[must_use]
pub fn allow(id: &str, input: &Value, rules: &[Value]) -> String {
    let mut answer = json!({ "behavior": "allow", "updatedInput": input });
    if !rules.is_empty() {
        answer["updatedPermissions"] = Value::Array(rules.to_vec());
    }
    control_response(id, &answer)
}

/// The permission update that gives Claude a folder for the rest of its run, to hand back with an
/// allow (ADR 0078).
#[must_use]
pub fn add_directory(folder: &str) -> Value {
    json!({ "type": "addDirectories", "directories": [folder], "destination": "session" })
}

/// Refuses to let a tool run, telling Claude why; `interrupt` also stops the turn.
#[must_use]
pub fn deny(id: &str, message: &str, interrupt: bool) -> String {
    control_response(
        id,
        &json!({ "behavior": "deny", "message": message, "interrupt": interrupt }),
    )
}

/// Refuses a request of a kind Arden Code does not serve, by its subtype.
#[must_use]
pub fn not_served(id: &str, subtype: &str) -> String {
    refuse(id, &format!("Arden Code does not serve {subtype}"))
}

/// Answers a request the driver does not serve with an error.
#[must_use]
pub fn refuse(id: &str, reason: &str) -> String {
    json!({
        "type": "control_response",
        "response": { "subtype": "error", "request_id": id, "error": reason }
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn result_of(frame: &serde_json::Value) -> Option<Frame> {
        parse(&frame.to_string())
    }

    #[test]
    fn a_result_is_a_success_only_when_it_says_so_with_a_known_subtype() {
        let success =
            json!({ "type": "result", "subtype": "success", "is_error": false, "result": "Done." });

        assert_eq!(
            result_of(&success),
            Some(Frame::Result {
                is_error: false,
                text: Some("Done.".into()),
                by_itself: false
            })
        );
    }

    #[test]
    fn a_result_without_is_error_or_subtype_is_not_a_success() {
        for malformed in [
            json!({ "type": "result", "subtype": "success", "result": "Done." }),
            json!({ "type": "result", "is_error": false, "result": "Done." }),
            json!({ "type": "result", "subtype": "success", "is_error": "no" }),
            json!({ "type": "result", "subtype": "finished", "is_error": false }),
        ] {
            let Some(Frame::Result { is_error, text, .. }) = result_of(&malformed) else {
                panic!("a result: {malformed}");
            };
            assert!(is_error, "{malformed}");
            assert!(text.is_some_and(|text| !text.is_empty()), "{malformed}");
        }
    }

    #[test]
    fn an_error_subtype_fails_the_result_whatever_is_error_says() {
        let frame = json!({ "type": "result", "subtype": "error_max_turns", "is_error": false });

        assert!(matches!(
            result_of(&frame),
            Some(Frame::Result { is_error: true, .. })
        ));
    }

    #[test]
    fn an_answer_with_an_unknown_subtype_is_an_error() {
        let frame = json!({ "type": "control_response", "response": { "subtype": "maybe", "request_id": "r1" } });

        let Some(Frame::Response { id, error, .. }) = result_of(&frame) else {
            panic!("a response");
        };
        assert_eq!(id, "r1");
        assert!(error.is_some_and(|error| !error.is_empty()));
    }

    /// The frames of the real Claude Code 2.1.286, signed out: its answer to `initialize`, then to
    /// a message. Recorded with no API call, and redacted.
    const SIGNED_OUT: &str = include_str!("fixtures/signed-out-2.1.286.ndjson");

    fn frames(text: &str) -> Vec<Frame> {
        text.lines().filter_map(parse).collect()
    }

    #[test]
    fn reads_the_real_claude_codes_answer_to_initialize_and_to_a_message_while_signed_out() {
        let frames = frames(SIGNED_OUT);

        assert_eq!(frames.len(), 7, "every line is a frame");
        assert!(
            matches!(
                &frames[2],
                Frame::Response { id, error: None, answer }
                    if id == "req_1"
                        && answer["commands"].is_array()
                        && answer["models"].is_array()
            ),
            "the answer to initialize, which carries the lists: {:?}",
            frames[2]
        );
        assert!(matches!(
            &frames[3],
            Frame::Init { session_id, terminal_commands }
                if session_id == "00000000-0000-4000-8000-000000000002"
                    && terminal_commands == &["doctor", "color", "focus", "reload-plugins"]
        ));
        assert!(
            matches!(&frames[1], Frame::CommandsChanged { commands } if commands.len() == 49),
            "the push of the commands"
        );
        assert_eq!(
            frames[5],
            Frame::Assistant {
                message_id: "00000000-0000-4000-8000-000000000006".into(),
                blocks: vec![Block::Text("Not logged in · Please run /login".into())],
                error: Some("authentication_failed".into()),
                subagent: false,
                entry_id: Some("00000000-0000-4000-8000-000000000007".into()),
            }
        );
        assert_eq!(
            frames[6],
            Frame::Result {
                is_error: true,
                text: Some("Not logged in · Please run /login".into()),
                by_itself: false,
            }
        );
        assert!(matches!(frames[0], Frame::Other));
        assert_eq!(
            frames[4],
            Frame::Status {
                permission_mode: None
            },
            "a status that names no mode"
        );
    }

    #[test]
    fn reads_a_message_as_it_streams() {
        let lines = [
            r#"{"type":"stream_event","event":{"type":"message_start","message":{"id":"msg_1","content":[]}},"parent_tool_use_id":null,"session_id":"s"}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}},"parent_tool_use_id":null,"session_id":"s"}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Let me look."}},"parent_tool_use_id":null,"session_id":"s"}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}},"parent_tool_use_id":null,"session_id":"s"}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Good "}},"parent_tool_use_id":null,"session_id":"s"}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_1","name":"Read","input":{}}},"parent_tool_use_id":null,"session_id":"s"}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\"file"}},"parent_tool_use_id":null,"session_id":"s"}"#,
            r#"{"type":"stream_event","event":{"type":"content_block_stop","index":2},"parent_tool_use_id":"toolu_9","session_id":"s"}"#,
        ];

        let read: Vec<Frame> = lines.iter().filter_map(|line| parse(line)).collect();

        let stream = |event, subagent| Frame::Stream { event, subagent };
        assert_eq!(
            read,
            vec![
                stream(
                    StreamEvent::MessageStart {
                        message_id: "msg_1".into()
                    },
                    false
                ),
                stream(
                    StreamEvent::BlockStart {
                        index: 0,
                        block: Block::Thinking(String::new())
                    },
                    false
                ),
                stream(
                    StreamEvent::ThinkingDelta {
                        index: 0,
                        text: "Let me look.".into()
                    },
                    false
                ),
                stream(
                    StreamEvent::BlockStart {
                        index: 1,
                        block: Block::Text(String::new())
                    },
                    false
                ),
                stream(
                    StreamEvent::TextDelta {
                        index: 1,
                        text: "Good ".into()
                    },
                    false
                ),
                stream(
                    StreamEvent::BlockStart {
                        index: 2,
                        block: Block::ToolUse {
                            id: "toolu_1".into(),
                            name: "Read".into(),
                            input: json!({})
                        }
                    },
                    false
                ),
                stream(StreamEvent::Other, false),
                stream(StreamEvent::Other, true),
            ]
        );
    }

    #[test]
    fn reads_a_complete_message_with_a_tool_call() {
        let line = r#"{"type":"assistant","message":{"id":"msg_2","role":"assistant","content":[{"type":"text","text":"Reading it."},{"type":"tool_use","id":"toolu_1","name":"Read","input":{"file_path":"C:\\demo\\a.rs"}},{"type":"server_tool_use","id":"x"}]},"parent_tool_use_id":null,"session_id":"s","uuid":"u"}"#;

        assert_eq!(
            parse(line),
            Some(Frame::Assistant {
                message_id: "msg_2".into(),
                blocks: vec![
                    Block::Text("Reading it.".into()),
                    Block::ToolUse {
                        id: "toolu_1".into(),
                        name: "Read".into(),
                        input: json!({ "file_path": r"C:\demo\a.rs" })
                    },
                    Block::Other,
                ],
                error: None,
                subagent: false,
                entry_id: Some("u".into()),
            })
        );
    }

    #[test]
    fn reads_the_id_of_a_message_claude_code_sends_back_and_of_each_assistant_entry() {
        // As Claude Code 2.1.332 sent them with `--replay-user-messages` (ADR 0071).
        let replayed = r#"{"type":"user","message":{"role":"user","content":"create a.txt"},"parent_tool_use_id":null,"session_id":"s","uuid":"5c1e0f7a-1111-4b2c-9d3e-000000000001","timestamp":"2026-11-29T10:00:00.000Z","isReplay":true}"#;
        let entry = r#"{"type":"assistant","message":{"id":"msg_1","role":"assistant","content":[{"type":"text","text":"Done."}]},"parent_tool_use_id":null,"session_id":"s","uuid":"5c1e0f7a-1111-4b2c-9d3e-000000000002"}"#;
        let a_subagent_s = r#"{"type":"user","message":{"role":"user","content":"look"},"parent_tool_use_id":"toolu_9","session_id":"s","uuid":"u","isReplay":true}"#;

        assert_eq!(
            parse(replayed),
            Some(Frame::UserMessage {
                id: "5c1e0f7a-1111-4b2c-9d3e-000000000001".into()
            })
        );
        assert!(matches!(
            parse(entry),
            Some(Frame::Assistant { entry_id: Some(id), .. }) if id == "5c1e0f7a-1111-4b2c-9d3e-000000000002"
        ));
        assert!(
            !matches!(parse(a_subagent_s), Some(Frame::UserMessage { .. })),
            "a subagent's message is not the person's"
        );
    }

    #[test]
    fn reads_the_results_of_tools_in_either_shape_claude_code_sends_them() {
        let line = r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"fn main() {}"},{"type":"tool_result","tool_use_id":"toolu_2","is_error":true,"content":[{"type":"text","text":"No such file"},{"type":"image","source":{}},{"type":"text","text":"Try again"}]}]},"parent_tool_use_id":null,"session_id":"s","tool_use_result":{"type":"create","filePath":"a.rs"}}"#;

        assert_eq!(
            parse(line),
            Some(Frame::ToolResults {
                results: vec![
                    ToolResult {
                        tool_use_id: "toolu_1".into(),
                        text: "fn main() {}".into(),
                        is_error: false
                    },
                    ToolResult {
                        tool_use_id: "toolu_2".into(),
                        text: "No such file\nTry again".into(),
                        is_error: true
                    },
                ],
                outcome: Some(json!({ "type": "create", "filePath": "a.rs" })),
                subagent: false,
            })
        );
    }

    #[test]
    fn reads_claude_codes_requests_and_the_ones_it_gives_up_on() {
        let asks = r#"{"type":"control_request","request_id":"r7","request":{"subtype":"can_use_tool","tool_name":"Bash","input":{"command":"npm test","description":"Run the tests"},"tool_use_id":"toolu_3","permission_suggestions":[{"type":"addRules","rules":[{"toolName":"Bash","ruleContent":"npm test:*"}],"behavior":"allow","destination":"localSettings"}]}}"#;
        let hook = r#"{"type":"control_request","request_id":"r8","request":{"subtype":"hook_callback","callback_id":"c"}}"#;
        let cancel = r#"{"type":"control_cancel_request","request_id":"r7"}"#;
        let failed = r#"{"type":"control_response","response":{"subtype":"error","request_id":"arden-2","error":"no turn to interrupt"}}"#;

        assert_eq!(
            parse(asks),
            Some(Frame::Request {
                id: "r7".into(),
                request: Request::CanUseTool(Permission {
                    tool: "Bash".into(),
                    input: json!({ "command": "npm test", "description": "Run the tests" }),
                    tool_use_id: Some("toolu_3".into()),
                    suggestions: vec![json!({
                        "type": "addRules",
                        "rules": [{ "toolName": "Bash", "ruleContent": "npm test:*" }],
                        "behavior": "allow",
                        "destination": "localSettings"
                    })],
                    reason: None,
                })
            })
        );
        assert_eq!(
            parse(hook),
            Some(Frame::Request {
                id: "r8".into(),
                request: Request::Other("hook_callback".into())
            })
        );
        assert_eq!(parse(cancel), Some(Frame::Cancel { id: "r7".into() }));
        assert_eq!(
            parse(failed),
            Some(Frame::Response {
                id: "arden-2".into(),
                error: Some("no turn to interrupt".into()),
                answer: Value::Null
            })
        );
    }

    #[test]
    fn reads_the_start_and_end_of_background_work_and_its_hand_over_inside_a_reply() {
        assert_eq!(
            parse(
                r#"{"type":"system","subtype":"task_started","task_id":"b1","task_type":"local_bash","description":"npm test","is_backgrounded":false}"#
            ),
            Some(Frame::TaskStarted {
                task_id: "b1".into(),
                foreground: true,
                task_type: Some("local_bash".into()),
                description: "npm test".into()
            })
        );
        assert_eq!(
            parse(r#"{"type":"system","subtype":"task_started","task_id":"a1"}"#),
            Some(Frame::TaskStarted {
                task_id: "a1".into(),
                foreground: false,
                task_type: None,
                description: String::new()
            })
        );
        assert_eq!(
            parse(
                r#"{"type":"system","subtype":"task_updated","task_id":"b1","patch":{"is_backgrounded":true}}"#
            ),
            Some(Frame::TaskUpdated {
                task_id: "b1".into(),
                backgrounded: Some(true),
                ended: false
            })
        );
        assert_eq!(
            parse(
                r#"{"type":"system","subtype":"task_updated","task_id":"b1","patch":{"status":"killed","end_time":1}}"#
            ),
            Some(Frame::TaskUpdated {
                task_id: "b1".into(),
                backgrounded: None,
                ended: true
            })
        );
        assert_eq!(
            parse(
                r#"{"type":"system","subtype":"task_notification","task_id":"a1","status":"completed","summary":"Found three files."}"#
            ),
            Some(Frame::TaskNotification {
                task_id: "a1".into(),
                summary: "Found three files.".into(),
                status: Some("completed".into()),
                ambient: false
            })
        );
        assert_eq!(
            parse(
                r#"{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"b1","task_type":"local_bash","description":"npm run dev"},{"task_id":"d1","task_type":"local_agent","description":"Dreaming","ambient":true}]}"#
            ),
            Some(Frame::BackgroundTasksChanged {
                tasks: vec![
                    ListedTask {
                        task_id: "b1".into(),
                        task_type: Some("local_bash".into()),
                        description: "npm run dev".into(),
                        ambient: false
                    },
                    ListedTask {
                        task_id: "d1".into(),
                        task_type: Some("local_agent".into()),
                        description: "Dreaming".into(),
                        ambient: true
                    }
                ]
            })
        );
        assert_eq!(
            parse(
                r#"{"type":"user","message":{"role":"user","content":"<task-notification>done</task-notification>"},"isReplay":true,"uuid":"n1","origin":{"kind":"task-notification"}}"#
            ),
            Some(Frame::NotificationReplayed)
        );
    }

    #[test]
    fn skips_what_it_does_not_know_and_refuses_what_is_not_json() {
        assert_eq!(parse(r#"{"type":"auth_status","x":1}"#), Some(Frame::Other));
        assert_eq!(parse(r#"{"no_type":true}"#), Some(Frame::Other));
        assert_eq!(parse("Warning: something on stdout"), None);
        assert_eq!(parse(""), None);
    }

    #[test]
    fn reads_the_permission_mode_claude_code_reports_and_asks_for_another() {
        // As Claude Code 2.1.292 sent it after `set_permission_mode`.
        assert_eq!(
            parse(
                r#"{"type":"system","subtype":"status","status":null,"permissionMode":"plan","uuid":"u","session_id":"s"}"#
            ),
            Some(Frame::Status {
                permission_mode: Some("plan".into())
            })
        );
        assert_eq!(
            parse(r#"{"type":"system","subtype":"status","status":"compacting"}"#),
            Some(Frame::Status {
                permission_mode: None
            })
        );
        assert_eq!(
            value(&set_permission_mode("arden-mode-4", "acceptEdits")),
            json!({ "type": "control_request", "request_id": "arden-mode-4", "request": { "subtype": "set_permission_mode", "mode": "acceptEdits" } })
        );
    }

    #[test]
    fn reads_what_claude_code_learned_about_the_usage_limits() {
        assert_eq!(
            parse(
                r#"{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","rateLimitType":"five_hour"},"uuid":"u","session_id":"s"}"#
            ),
            Some(Frame::RateLimit(
                json!({ "status": "allowed", "rateLimitType": "five_hour" })
            ))
        );
        assert_eq!(
            value(&get_usage("arden-usage-3")),
            json!({ "type": "control_request", "request_id": "arden-usage-3", "request": { "subtype": "get_usage", "skip_behaviors": true } })
        );
    }

    fn value(line: &str) -> Value {
        serde_json::from_str(line).expect("JSON")
    }

    #[test]
    fn writes_the_frames_arden_code_sends() {
        assert_eq!(
            value(&initialize("arden-1")),
            json!({ "type": "control_request", "request_id": "arden-1", "request": { "subtype": "initialize", "hooks": null } })
        );
        assert_eq!(
            value(&interrupt("arden-2")),
            json!({ "type": "control_request", "request_id": "arden-2", "request": { "subtype": "interrupt" } })
        );
        assert_eq!(
            value(&user_message("Fix the \"build\"\nplease")),
            json!({ "type": "user", "message": { "role": "user", "content": "Fix the \"build\"\nplease" }, "parent_tool_use_id": null, "session_id": "", "priority": "later" })
        );
        assert_eq!(
            value(&deny("r7", "Not now.", true)),
            json!({ "type": "control_response", "response": { "subtype": "success", "request_id": "r7", "response": { "behavior": "deny", "message": "Not now.", "interrupt": true } } })
        );
        assert_eq!(
            value(&refuse("r8", "not supported")),
            json!({ "type": "control_response", "response": { "subtype": "error", "request_id": "r8", "error": "not supported" } })
        );
        assert!(!initialize("arden-1").contains('\n'), "one frame per line");
    }

    #[test]
    fn allowing_hands_back_the_input_and_any_rule_to_remember() {
        let input = json!({ "command": "npm test" });
        let rule = json!({ "type": "addRules", "rules": [], "behavior": "allow", "destination": "localSettings" });

        assert_eq!(
            value(&allow("r7", &input, &[])),
            json!({ "type": "control_response", "response": { "subtype": "success", "request_id": "r7", "response": { "behavior": "allow", "updatedInput": { "command": "npm test" } } } })
        );
        assert_eq!(
            value(&allow("r7", &input, std::slice::from_ref(&rule))),
            json!({ "type": "control_response", "response": { "subtype": "success", "request_id": "r7", "response": { "behavior": "allow", "updatedInput": { "command": "npm test" }, "updatedPermissions": [rule] } } })
        );
    }
}
