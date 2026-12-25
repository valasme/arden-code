//! The Claude driver, run by the store as the app runs it (ADR 0038). Each test plays a script of
//! what Claude Code writes, and checks what the session records and what the driver wrote.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use arden_core::error::ErrorCode;
use serde_json::{Value, json};

use super::driver::{ClaudeDriver, SIDE_HISTORY_BUDGET};
use super::launch::{Conversation, LaunchError};
use super::script::{Scripted, Step, handshake};
use crate::background::{BackgroundWork, FinishedTask, TaskEnd, TaskKind};
use crate::changes::{ChangeBody, ChangeLine, Hunk, LineKind};
use crate::demo::DemoDriver;
use crate::driver::{
    AgentDriver, Agents, Answer, AnsweredSideQuestion, PlanAnswer, SessionChange, SideAnswerEvent,
};
use crate::model::{
    AgentKind, ApprovalAction, ApprovalState, Effort, FileChangeKind, Item, Model, PermissionMode,
    PlanState, Question, QuestionAnswer, QuestionOption, QuestionState, RewindIds, StatusKind,
    ToolStatus, Turn, TurnEvent, TurnOrigin, TurnStatus,
};
use crate::playground;
use crate::store::{SessionEvent, SessionStore, StoreError};
use crate::test_support::{joined, until, until_some};
use crate::usage::{UsageReport, UsageStatus, UsageWindow, UsageWindowKind};

const FOLDER: &str = r"C:\Projects\demo";

/// A store whose Claude sessions are answered by `driver`, working in `folder`'s Playground.
fn store_in(folder: &Path, driver: &Arc<ClaudeDriver>) -> SessionStore {
    SessionStore::new(
        vec![playground::describe(folder)],
        Agents {
            demo: Arc::new(DemoDriver::instant()),
            claude: driver.clone(),
        },
    )
}

fn store(driver: &Arc<ClaudeDriver>) -> SessionStore {
    store_in(Path::new(FOLDER), driver)
}

fn claude(scripts: Vec<Result<Vec<Step>, LaunchError>>) -> (Arc<Scripted>, Arc<ClaudeDriver>) {
    claude_with(scripts, |driver| driver)
}

/// [`claude`], with the driver set up by `setup` first.
fn claude_with(
    scripts: Vec<Result<Vec<Step>, LaunchError>>,
    setup: impl FnOnce(ClaudeDriver) -> ClaudeDriver,
) -> (Arc<Scripted>, Arc<ClaudeDriver>) {
    let scripted = Arc::new(Scripted::new(scripts));
    // A script that does not answer the driver's question about the context window, as most do not,
    // holds no reply up for long.
    let driver =
        ClaudeDriver::new(scripted.clone()).with_context_patience(Duration::from_millis(20));
    (scripted, Arc::new(setup(driver)))
}

fn claude_session(store: &SessionStore) -> String {
    store
        .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
        .expect("a session")
        .id
}

/// Sends a message and lets the driver answer it, as the app does. Answers what the UI was sent.
fn send(store: &SessionStore, session: &str, prompt: &str) -> Vec<TurnEvent> {
    let turn = store.start_turn(session, prompt).expect("a turn");
    let mut events = Vec::new();
    store
        .stream_reply(session, &turn, |event| {
            events.push(event.clone());
            true
        })
        .expect("saved");
    events
}

fn turn(store: &SessionStore, session: &str, number: usize) -> Turn {
    store.session(session).expect("the session").turns[number].clone()
}

/// A piece of a message, as Claude Code streams it.
fn stream(event: &Value) -> Step {
    Step::Play(
        json!({ "type": "stream_event", "event": event, "parent_tool_use_id": null, "session_id": "c1" }),
    )
}

fn assistant(message_id: &str, content: &Value) -> Step {
    Step::Play(json!({
        "type": "assistant",
        "message": { "id": message_id, "role": "assistant", "content": content },
        "parent_tool_use_id": null,
        "session_id": "c1"
    }))
}

fn message(text: &str) -> Step {
    Step::Expect(json!({ "type": "user", "message": { "role": "user", "content": text } }))
}

fn success(text: &str) -> Step {
    Step::Play(
        json!({ "type": "result", "subtype": "success", "is_error": false, "result": text, "session_id": "c1" }),
    )
}

/// The text and thinking of a turn, in order.
fn texts(turn: &Turn) -> Vec<(&'static str, String)> {
    turn.items
        .iter()
        .filter_map(|item| match item {
            Item::Text { text, .. } => Some(("text", text.clone())),
            Item::Thinking { text, .. } => Some(("thinking", text.clone())),
            _ => None,
        })
        .collect()
}

// T3 Code recordings, trimmed to one block and anonymized (docs/research/claude-thinking.md).
#[test]
fn thinking_reaches_the_page_as_it_arrives_even_when_the_deltas_have_no_words() {
    for (frames, expected) in [
        (
            include_str!("fixtures/thinking-2.1.355.ndjson"),
            r#"Now I'll call the export tool with folder "docs" and seconds 20."#,
        ),
        (include_str!("fixtures/thinking-2.1.268.ndjson"), ""),
    ] {
        let mut script = handshake();
        script.push(message("Start"));
        script.extend(frames.lines().map(|line| Step::PlayLine(line.to_owned())));
        script.push(success("Done"));
        let (scripted, driver) = claude(vec![Ok(script)]);
        let store = store(&driver);
        let session = claude_session(&store);
        let events = send(&store, &session, "Start");
        scripted.assert_followed();
        let live: String = events
            .iter()
            .filter_map(|event| match event {
                TurnEvent::TextDelta { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(live, expected);
        assert!(texts(&turn(&store, &session, 0)).contains(&("thinking", expected.to_owned())));
    }
}

#[test]
fn claude_streams_its_thinking_and_text_and_ends_with_its_result() {
    let mut script = handshake();
    script.extend([
        message("Say hello"),
        Step::Play(json!({ "type": "system", "subtype": "init", "session_id": "c1" })),
        stream(&json!({ "type": "message_start", "message": { "id": "msg_1" } })),
        stream(&json!({ "type": "content_block_start", "index": 0, "content_block": { "type": "thinking", "thinking": "" } })),
        stream(&json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "thinking_delta", "thinking": "A greeting." } })),
        stream(&json!({ "type": "content_block_start", "index": 1, "content_block": { "type": "text", "text": "" } })),
        stream(&json!({ "type": "content_block_delta", "index": 1, "delta": { "type": "text_delta", "text": "Good " } })),
        stream(&json!({ "type": "content_block_delta", "index": 1, "delta": { "type": "text_delta", "text": "morning!" } })),
        assistant("msg_1", &json!([{ "type": "thinking", "thinking": "A greeting." }, { "type": "text", "text": "Good morning!" }])),
        success("Good morning!"),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    let events = send(&store, &session, "Say hello");

    scripted.assert_followed();
    let turn = turn(&store, &session, 0);
    assert_eq!(turn.status, TurnStatus::Done);
    assert_eq!(
        texts(&turn),
        vec![
            ("thinking", "A greeting.".to_owned()),
            ("text", "Good morning!".to_owned())
        ]
    );
    // Every piece streamed live, in order, each into its own item: none dropped on the way,
    // whatever the turn holds once Claude sends the whole message.
    let live: Vec<(&str, &str)> = events
        .iter()
        .filter_map(|event| match event {
            TurnEvent::TextDelta { item_id, text, .. } => Some((item_id.as_str(), text.as_str())),
            _ => None,
        })
        .collect();
    let (thinking, text) = (
        format!("{}-msg_1-0", turn.id),
        format!("{}-msg_1-1", turn.id),
    );
    assert_eq!(
        live,
        vec![
            (thinking.as_str(), "A greeting."),
            (text.as_str(), "Good "),
            (text.as_str(), "morning!"),
        ]
    );
    assert!(matches!(events.last(), Some(TurnEvent::Finished { .. })));
}

fn tool_result(tool_use_id: &str, content: &str, is_error: bool) -> Step {
    Step::Play(json!({
        "type": "user",
        "message": { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": tool_use_id, "content": content, "is_error": is_error }] },
        "parent_tool_use_id": null,
        "session_id": "c1"
    }))
}

#[test]
fn a_tool_call_shows_what_claude_asked_for_and_ends_with_what_the_tool_answered() {
    let mut script = handshake();
    script.extend([
        message("Build it"),
        stream(&json!({ "type": "message_start", "message": { "id": "msg_1" } })),
        stream(&json!({ "type": "content_block_start", "index": 0, "content_block": { "type": "tool_use", "id": "toolu_1", "name": "Read", "input": {} } })),
        stream(&json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "input_json_delta", "partial_json": "{\"file_path\":" } })),
        assistant("msg_1", &json!([{ "type": "tool_use", "id": "toolu_1", "name": "Read", "input": { "file_path": r"C:\Projects\demo\src\main.rs" } }])),
        tool_result("toolu_1", "fn main() {}", false),
        assistant("msg_2", &json!([{ "type": "tool_use", "id": "toolu_2", "name": "Bash", "input": { "command": "cargo build", "description": "Build the project" } }])),
        tool_result("toolu_2", "error[E0601]: `main` function not found", true),
        assistant("msg_3", &json!([{ "type": "text", "text": "The build failed." }])),
        success("The build failed."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    let events = send(&store, &session, "Build it");

    scripted.assert_followed();
    assert!(
        events.iter().any(|event| matches!(
            event,
            TurnEvent::ItemAdded { item: Item::ToolCall { name, status: ToolStatus::Running, .. }, .. } if name == "Read"
        )),
        "the tool call shows while it runs: {events:#?}"
    );
    let tools: Vec<(String, String, ToolStatus, Option<String>)> = turn(&store, &session, 0)
        .items
        .into_iter()
        .filter_map(|item| match item {
            Item::ToolCall {
                name,
                input,
                status,
                output,
                ..
            } => Some((name, input, status, output)),
            _ => None,
        })
        .collect();
    assert_eq!(
        tools,
        vec![
            (
                "Read".to_owned(),
                r"src\main.rs".to_owned(),
                ToolStatus::Done,
                Some("fn main() {}".to_owned())
            ),
            (
                "Bash".to_owned(),
                "cargo build".to_owned(),
                ToolStatus::Failed,
                Some("error[E0601]: `main` function not found".to_owned())
            ),
        ]
    );
}

/// What a tool answered, with Claude Code's own account of what it did.
fn tool_result_with(tool_use_id: &str, content: &str, outcome: &Value) -> Step {
    Step::Play(json!({
        "type": "user",
        "message": { "role": "user", "content": [{ "type": "tool_result", "tool_use_id": tool_use_id, "content": content }] },
        "parent_tool_use_id": null,
        "session_id": "c1",
        "tool_use_result": outcome
    }))
}

#[test]
fn files_claude_edits_and_writes_show_as_file_changes_with_their_lines() {
    let main = r"C:\Projects\demo\src\main.rs";
    let notes = r"C:\Projects\demo\NOTES.md";
    let readme = r"C:\Projects\demo\README.md";
    let mut script = handshake();
    script.extend([
        message("Tidy up"),
        assistant("msg_1", &json!([{ "type": "tool_use", "id": "toolu_e", "name": "Edit", "input": { "file_path": main, "old_string": "a", "new_string": "b" } }])),
        tool_result_with(
            "toolu_e",
            "The file was updated.",
            &json!({
                "filePath": main,
                "oldString": "a",
                "newString": "b",
                "structuredPatch": [
                    { "oldStart": 1, "oldLines": 3, "newStart": 1, "newLines": 4, "lines": [" fn main() {", "-    a();", "+    b();", "+    c();", " }"] },
                    { "oldStart": 9, "oldLines": 1, "newStart": 10, "newLines": 0, "lines": ["-// old"] }
                ]
            }),
        ),
        assistant("msg_2", &json!([{ "type": "tool_use", "id": "toolu_c", "name": "Write", "input": { "file_path": notes, "content": "one\ntwo\nthree\n" } }])),
        tool_result_with(
            "toolu_c",
            "File created.",
            &json!({ "type": "create", "filePath": notes, "content": "one\ntwo\nthree\n", "structuredPatch": [] }),
        ),
        assistant("msg_3", &json!([{ "type": "tool_use", "id": "toolu_u", "name": "Write", "input": { "file_path": readme, "content": "# Demo\nNew\n" } }])),
        tool_result_with(
            "toolu_u",
            "File updated.",
            &json!({
                "type": "update",
                "filePath": readme,
                "content": "# Demo\nNew\n",
                "structuredPatch": [{ "oldStart": 1, "oldLines": 2, "newStart": 1, "newLines": 2, "lines": [" # Demo", "-Old", "+New"] }]
            }),
        ),
        success("Tidied."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Tidy up");

    scripted.assert_followed();
    let turn = turn(&store, &session, 0);
    let changes: Vec<(String, FileChangeKind, u32, u32)> = turn
        .items
        .iter()
        .filter_map(|item| match item {
            Item::FileChange {
                path,
                change,
                added,
                removed,
                ..
            } => Some((path.clone(), *change, *added, *removed)),
            _ => None,
        })
        .collect();
    assert_eq!(
        changes,
        vec![
            (r"src\main.rs".to_owned(), FileChangeKind::Modified, 2, 2),
            ("NOTES.md".to_owned(), FileChangeKind::Created, 3, 0),
            ("README.md".to_owned(), FileChangeKind::Modified, 1, 1),
        ]
    );
    let edit = turn
        .items
        .iter()
        .position(|item| matches!(item, Item::ToolCall { name, .. } if name == "Edit"))
        .expect("the edit's tool call");
    assert!(
        matches!(&turn.items[edit + 1], Item::FileChange { path, .. } if path == r"src\main.rs"),
        "the change follows its tool call: {:#?}",
        turn.items
    );
    assert_eq!(
        bodies(&turn),
        vec![
            Some(lines(&[
                (
                    "@@ -1,3 +1,4 @@",
                    &[" fn main() {", "-    a();", "+    b();", "+    c();", " }"]
                ),
                ("@@ -9 +10,0 @@", &["-// old"]),
            ])),
            Some(lines(&[("@@ -0,0 +1,3 @@", &["+one", "+two", "+three"])])),
            Some(lines(&[("@@ -1,2 +1,2 @@", &[" # Demo", "-Old", "+New"])])),
        ]
    );
}

#[test]
fn an_edit_of_more_than_2000_lines_keeps_its_counts_but_not_its_lines() {
    let big = r"C:\Projects\demo\big.txt";
    let removed: Vec<String> = (0..1_000).map(|n| format!("-old {n}")).collect();
    let added: Vec<String> = (0..1_001).map(|n| format!("+new {n}")).collect();
    let lines = [removed, added].concat();
    let mut script = handshake();
    script.extend([
        message("Rewrite it"),
        assistant("msg_1", &json!([{ "type": "tool_use", "id": "toolu_e", "name": "Edit", "input": { "file_path": big, "old_string": "old", "new_string": "new" } }])),
        tool_result_with(
            "toolu_e",
            "The file was updated.",
            &json!({
                "filePath": big,
                "structuredPatch": [
                    { "oldStart": 1, "oldLines": 1_000, "newStart": 1, "newLines": 1_001, "lines": lines }
                ]
            }),
        ),
        success("Rewritten."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Rewrite it");

    scripted.assert_followed();
    let turn = turn(&store, &session, 0);
    assert!(
        turn.items.iter().any(|item| matches!(
            item,
            Item::FileChange {
                added: 1_001,
                removed: 1_000,
                body: Some(ChangeBody::TooLarge),
                ..
            }
        )),
        "{:#?}",
        turn.items
    );
}

#[test]
fn a_notebook_edit_has_no_lines_to_open_to() {
    let notebook = r"C:\Projects\demo\analysis.ipynb";
    let mut script = handshake();
    script.extend([
        message("Fix the cell"),
        assistant("msg_1", &json!([{ "type": "tool_use", "id": "toolu_n", "name": "NotebookEdit", "input": { "notebook_path": notebook, "new_source": "print(2)" } }])),
        tool_result_with(
            "toolu_n",
            "Updated cell 1.",
            &json!({ "notebook_path": notebook, "new_source": "print(2)", "edit_mode": "replace", "cell_type": "code", "error": null }),
        ),
        success("Fixed."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Fix the cell");

    scripted.assert_followed();
    assert_eq!(bodies(&turn(&store, &session, 0)), vec![None]);
}

#[test]
fn an_edit_that_changed_no_line_has_no_lines_to_open_to() {
    let empty = r"C:\Projects\demo\.gitkeep";
    let readme = r"C:\Projects\demo\README.md";
    let mut script = handshake();
    script.extend([
        message("Keep the folder"),
        assistant("msg_1", &json!([{ "type": "tool_use", "id": "toolu_c", "name": "Write", "input": { "file_path": empty, "content": "" } }])),
        tool_result_with(
            "toolu_c",
            "File created.",
            &json!({ "type": "create", "filePath": empty, "content": "", "structuredPatch": [] }),
        ),
        assistant("msg_2", &json!([{ "type": "tool_use", "id": "toolu_u", "name": "Write", "input": { "file_path": readme, "content": "# Demo\n" } }])),
        tool_result_with(
            "toolu_u",
            "File updated.",
            &json!({ "type": "update", "filePath": readme, "content": "# Demo\n", "structuredPatch": [] }),
        ),
        success("Kept."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Keep the folder");

    scripted.assert_followed();
    assert_eq!(bodies(&turn(&store, &session, 0)), vec![None, None]);
}

/// What each file change in a turn opens to.
fn bodies(turn: &Turn) -> Vec<Option<ChangeBody>> {
    turn.items
        .iter()
        .filter_map(|item| match item {
            Item::FileChange { body, .. } => Some(body.clone()),
            _ => None,
        })
        .collect()
}

/// What a file change opens to, from hunks written as Claude Code writes them.
fn lines(hunks: &[(&str, &[&str])]) -> ChangeBody {
    ChangeBody::Lines {
        hunks: hunks
            .iter()
            .map(|(header, lines)| Hunk {
                header: (*header).to_owned(),
                lines: lines
                    .iter()
                    .map(|line| {
                        let (marker, text) = line.split_at(1);
                        ChangeLine {
                            kind: match marker {
                                "+" => LineKind::Added,
                                "-" => LineKind::Removed,
                                _ => LineKind::Context,
                            },
                            text: text.to_owned(),
                        }
                    })
                    .collect(),
            })
            .collect(),
    }
}

#[test]
fn a_failed_edit_changes_no_file() {
    let main = r"C:\Projects\demo\src\main.rs";
    let mut script = handshake();
    script.extend([
        message("Edit it"),
        assistant("msg_1", &json!([{ "type": "tool_use", "id": "toolu_e", "name": "Edit", "input": { "file_path": main, "old_string": "a", "new_string": "b" } }])),
        tool_result("toolu_e", "String to replace not found in file.", true),
        success("It did not work."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Edit it");

    scripted.assert_followed();
    assert!(
        !turn(&store, &session, 0)
            .items
            .iter()
            .any(|item| matches!(item, Item::FileChange { .. }))
    );
}

/// The real Claude Code 2.1.286, signed out, as recorded with no API call (redacted).
const SIGNED_OUT: &str = include_str!("fixtures/signed-out-2.1.286.ndjson");

#[test]
fn the_real_claude_code_signed_out_fails_the_reply_and_says_how_to_sign_in() {
    let recorded: Vec<Value> = SIGNED_OUT
        .lines()
        .map(|line| serde_json::from_str(line).expect("a frame"))
        .collect();
    let mut script = vec![
        Step::Expect(json!({ "type": "control_request", "request": { "subtype": "initialize" } })),
        Step::Play(recorded[0].clone()),
        Step::Play(recorded[1].clone()),
        Step::Answer(recorded[2].clone()),
        message("Say hello"),
    ];
    script.extend(recorded[3..].iter().cloned().map(Step::Play));
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Say hello");

    scripted.assert_followed();
    let turn = turn(&store, &session, 0);
    assert_eq!(turn.status, TurnStatus::Failed);
    assert_eq!(
        turn.items,
        vec![Item::Error {
            id: format!("{}-error", turn.id),
            message: "Not logged in · Please run /login".into(),
            code: Some(ErrorCode::ClaudeSignedOut),
        }],
        "one error, with Arden Code's code, and no text from it"
    );
}

#[test]
fn claude_codes_own_error_fails_the_reply_with_its_words() {
    let mut script = handshake();
    script.extend([
        message("Hello"),
        Step::Play(json!({
            "type": "assistant",
            "message": { "id": "msg_1", "role": "assistant", "content": [{ "type": "text", "text": "API Error: Overloaded" }] },
            "error": "overloaded",
            "parent_tool_use_id": null,
            "session_id": "c1"
        })),
        Step::Play(json!({ "type": "result", "subtype": "success", "is_error": true, "result": "API Error: Overloaded" })),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Hello");

    scripted.assert_followed();
    let turn = turn(&store, &session, 0);
    assert_eq!(turn.status, TurnStatus::Failed);
    assert!(matches!(
        &turn.items[..],
        [Item::Error { message, code: Some(ErrorCode::ClaudeCouldNotAnswer), .. }] if message == "API Error: Overloaded"
    ));
}

#[test]
fn questions_that_cannot_be_read_are_answered_no() {
    let mut script = handshake();
    script.extend([
        message("Plan it"),
        Step::Play(json!({
            "type": "control_request",
            "request_id": "r1",
            "request": { "subtype": "can_use_tool", "tool_name": "AskUserQuestion", "input": { "questions": [] }, "tool_use_id": "toolu_1" }
        })),
        Step::Expect(json!({ "type": "control_response", "response": { "subtype": "success", "request_id": "r1", "response": { "behavior": "deny" } } })),
        success("I will decide myself."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Plan it");

    scripted.assert_followed();
    let turn = turn(&store, &session, 0);
    assert_eq!(turn.status, TurnStatus::Done);
    assert!(
        !turn
            .items
            .iter()
            .any(|item| matches!(item, Item::Questions { .. })),
        "nothing to show: {:#?}",
        turn.items
    );
}

#[test]
fn questions_asked_twice_in_one_request_are_answered_no() {
    // Claude Code reads the answers keyed by each question's text: two questions with one text
    // could not be told apart, so the request is answered no rather than shown, saying why, so
    // that Claude can ask them again told apart (#292).
    let asked = json!({
        "questions": [
            { "question": "Which one?", "header": "Library", "options": [{ "label": "React" }] },
            { "question": "Which one?", "header": "Checks", "options": [{ "label": "Tests" }] }
        ]
    });
    let mut script = handshake();
    script.extend([
        message("Plan it"),
        Step::Play(json!({
            "type": "control_request",
            "request_id": "r1",
            "request": { "subtype": "can_use_tool", "tool_name": "AskUserQuestion", "input": asked, "tool_use_id": "toolu_1" }
        })),
        Step::Expect(json!({ "type": "control_response", "response": { "subtype": "success", "request_id": "r1", "response": {
            "behavior": "deny",
            "message": "Two of these questions have the same text, so their answers could not be told apart, and the person did not see them. Ask each question in its own words."
        } } })),
        success("I will decide myself."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Plan it");

    scripted.assert_followed();
    let turn = turn(&store, &session, 0);
    assert!(
        !turn
            .items
            .iter()
            .any(|item| matches!(item, Item::Questions { .. })),
        "nothing to show: {:#?}",
        turn.items
    );
}

/// Claude asks `asked` with `AskUserQuestion`, then expects `answers` back with it, keyed as given.
fn asks_and_expects(asked: &Value, answers: &Value) -> Vec<Step> {
    let mut script = handshake();
    script.extend([
        message("Set it up"),
        Step::Play(json!({
            "type": "control_request",
            "request_id": "r1",
            "request": { "subtype": "can_use_tool", "tool_name": "AskUserQuestion", "input": asked, "tool_use_id": "toolu_q" }
        })),
        Step::Expect(json!({
            "type": "control_response",
            "response": {
                "subtype": "success",
                "request_id": "r1",
                "response": {
                    "behavior": "allow",
                    "updatedInput": { "questions": asked["questions"], "answers": answers }
                }
            }
        })),
        success("Done."),
    ]);
    script
}

/// The questions of the session's first turn, as its card shows them.
fn questions_shown(store: &SessionStore, session: &str) -> Vec<Question> {
    turn(store, session, 0)
        .items
        .into_iter()
        .find_map(|item| match item {
            Item::Questions { questions, .. } => Some(questions),
            _ => None,
        })
        .expect("the questions")
}

#[test]
fn answers_go_back_keyed_by_each_questions_text_exactly_as_claude_asked_it() {
    // Claude Code looks the answers up by the text it asked: one trimmed on the way would not be
    // found (#292).
    let asked = json!({
        "questions": [
            { "question": "  Which library?\n", "header": "Library", "options": [{ "label": "React" }] }
        ]
    });
    let (scripted, driver) = claude(vec![Ok(asks_and_expects(
        &asked,
        &json!({ "  Which library?\n": "React" }),
    ))]);
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);
    let replying = {
        let (store, session) = (Arc::clone(&store), session.clone());
        std::thread::spawn(move || send(&store, &session, "Set it up"))
    };

    let waiting = until_questions(&store, &session);
    // As the card answers: keyed by the question it shows.
    let shown = questions_shown(&store, &session);
    store
        .answer_questions(
            &session,
            &waiting,
            vec![answer(&shown[0].question, "React")],
        )
        .expect("answered");
    joined("the reply to end", replying, Duration::from_secs(10));

    scripted.assert_followed();
    assert_eq!(turn(&store, &session, 0).status, TurnStatus::Done);
}

#[test]
fn an_option_offered_twice_in_one_question_shows_once() {
    // The answer is the option's label, so two options with one label are one choice (#292).
    let asked = json!({
        "questions": [{
            "question": "Which library?",
            "header": "Library",
            "options": [
                { "label": "React", "description": "The one the app uses" },
                { "label": "Vue" },
                { "label": "React", "description": "Again" }
            ]
        }]
    });
    let (scripted, driver) = claude(vec![Ok(asks_and_expects(
        &asked,
        &json!({ "Which library?": "React" }),
    ))]);
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);
    let replying = {
        let (store, session) = (Arc::clone(&store), session.clone());
        std::thread::spawn(move || send(&store, &session, "Set it up"))
    };

    let waiting = until_questions(&store, &session);
    let shown = questions_shown(&store, &session);
    store
        .answer_questions(&session, &waiting, vec![answer("Which library?", "React")])
        .expect("answered");
    joined("the reply to end", replying, Duration::from_secs(10));

    scripted.assert_followed();
    assert_eq!(
        shown[0].options,
        vec![
            QuestionOption {
                label: "React".into(),
                description: Some("The one the app uses".into()),
            },
            QuestionOption {
                label: "Vue".into(),
                description: None,
            },
        ]
    );
}

/// What Claude asks: one question to choose one answer to, one to choose several.
fn two_questions() -> Value {
    json!({
        "questions": [
            {
                "question": "Which library should the app use?",
                "header": "Library",
                "options": [
                    { "label": "React", "description": "The one the app already uses" },
                    { "label": "Vue", "description": "" }
                ],
                "multiSelect": false
            },
            {
                "question": "Which checks should run?",
                "header": "Checks",
                "options": [{ "label": "Tests" }, { "label": "Lint" }, { "label": "Types" }],
                "multiSelect": true
            }
        ]
    })
}

/// Claude asks two questions with `AskUserQuestion`: the start of a script.
fn asks_two_questions() -> Vec<Step> {
    let mut script = handshake();
    script.extend([
        message("Set it up"),
        assistant(
            "msg_1",
            &json!([{ "type": "tool_use", "id": "toolu_q", "name": "AskUserQuestion", "input": two_questions() }]),
        ),
        Step::Play(json!({
            "type": "control_request",
            "request_id": "r1",
            "request": { "subtype": "can_use_tool", "tool_name": "AskUserQuestion", "input": two_questions(), "tool_use_id": "toolu_q" }
        })),
    ]);
    script
}

/// Waits until the session's first turn shows questions that wait, and answers their id.
fn until_questions(store: &SessionStore, session: &str) -> String {
    until_some("questions that wait", Duration::from_secs(10), || {
        store
            .session(session)
            .expect("the session")
            .turns
            .first()
            .and_then(|first| {
                first.items.iter().find_map(|item| match item {
                    Item::Questions {
                        id,
                        state: QuestionState::Waiting,
                        ..
                    } => Some(id.clone()),
                    _ => None,
                })
            })
    })
}

fn answer(question: &str, answer: &str) -> QuestionAnswer {
    QuestionAnswer {
        question: question.to_owned(),
        answer: answer.to_owned(),
    }
}

#[test]
fn questions_show_with_their_options_and_the_answers_go_back_keyed_by_each_questions_text() {
    let mut script = asks_two_questions();
    script.extend([
        Step::Expect(json!({
            "type": "control_response",
            "response": {
                "subtype": "success",
                "request_id": "r1",
                "response": {
                    "behavior": "allow",
                    "updatedInput": {
                        "questions": two_questions()["questions"],
                        "answers": {
                            "Which library should the app use?": "React",
                            "Which checks should run?": "Tests, Lint"
                        }
                    }
                }
            }
        })),
        tool_result("toolu_q", "The person answered.", false),
        success("React it is."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);
    let replying = {
        let (store, session) = (Arc::clone(&store), session.clone());
        std::thread::spawn(move || send(&store, &session, "Set it up"))
    };

    let waiting = until_questions(&store, &session);
    store
        .answer_questions(
            &session,
            &waiting,
            vec![
                // Out of order, and with one that was never asked: it is dropped.
                answer("Which checks should run?", "Tests, Lint"),
                answer("Is this asked?", "No"),
                answer("Which library should the app use?", "React"),
            ],
        )
        .expect("answered");
    joined("the reply to end", replying, Duration::from_secs(10));

    scripted.assert_followed();
    let turn = turn(&store, &session, 0);
    assert_eq!(turn.status, TurnStatus::Done);
    let questions = turn
        .items
        .iter()
        .find(|item| matches!(item, Item::Questions { .. }))
        .cloned()
        .expect("the questions");
    assert_eq!(
        questions,
        Item::Questions {
            id: format!("{}-questions-r1", turn.id),
            tool_call_id: Some(format!("{}-toolu_q", turn.id)),
            questions: vec![
                Question {
                    header: "Library".into(),
                    question: "Which library should the app use?".into(),
                    options: vec![
                        QuestionOption {
                            label: "React".into(),
                            description: Some("The one the app already uses".into()),
                        },
                        QuestionOption {
                            label: "Vue".into(),
                            description: None,
                        },
                    ],
                    multi_select: false,
                },
                Question {
                    header: "Checks".into(),
                    question: "Which checks should run?".into(),
                    options: ["Tests", "Lint", "Types"]
                        .into_iter()
                        .map(|label| QuestionOption {
                            label: label.into(),
                            description: None,
                        })
                        .collect(),
                    multi_select: true,
                },
            ],
            answers: vec![
                answer("Which library should the app use?", "React"),
                answer("Which checks should run?", "Tests, Lint"),
            ],
            state: QuestionState::Answered,
        }
    );
    assert!(
        !turn
            .items
            .iter()
            .any(|item| matches!(item, Item::ToolCall { .. })),
        "the card shows the questions, not their tool call: {:#?}",
        turn.items
    );
}

#[test]
fn stopping_while_questions_wait_answers_no_and_cancels_them() {
    let mut script = asks_two_questions();
    script.extend([
        Step::Expect(json!({
            "type": "control_response",
            "response": { "subtype": "success", "request_id": "r1", "response": { "behavior": "deny" } }
        })),
        Step::Expect(json!({ "type": "control_request", "request": { "subtype": "interrupt" } })),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);
    let replying = {
        let (store, session) = (Arc::clone(&store), session.clone());
        std::thread::spawn(move || send(&store, &session, "Set it up"))
    };

    let waiting = until_questions(&store, &session);
    store.stop_turn(&session).expect("stopped");
    joined("the reply to end", replying, Duration::from_secs(10));

    scripted.assert_followed();
    let stopped = turn(&store, &session, 0);
    assert_eq!(stopped.status, TurnStatus::Stopped);
    assert!(stopped.items.iter().any(|item| matches!(
        item,
        Item::Questions { id, state: QuestionState::Cancelled, .. } if *id == waiting
    )));
    assert_eq!(
        store.answer_questions(&session, &waiting, Vec::new()),
        Err(StoreError::NotWaiting),
        "questions that no longer wait take no answers"
    );
}

/// The rule Claude Code suggests for `npm test`.
fn npm_test_rule() -> Value {
    json!({ "type": "addRules", "rules": [{ "toolName": "Bash", "ruleContent": "npm test:*" }], "behavior": "allow", "destination": "localSettings" })
}

/// Claude asks to run the tests, with a rule to remember: the start of a script.
fn asks_to_run_the_tests() -> Vec<Step> {
    let mut script = handshake();
    script.extend([
        message("Run the tests"),
        assistant(
            "msg_1",
            &json!([{ "type": "tool_use", "id": "toolu_1", "name": "Bash", "input": { "command": "npm test", "description": "Run the tests" } }]),
        ),
        Step::Play(json!({
            "type": "control_request",
            "request_id": "r1",
            "request": {
                "subtype": "can_use_tool",
                "tool_name": "Bash",
                "input": { "command": "npm test", "description": "Run the tests" },
                "tool_use_id": "toolu_1",
                "permission_suggestions": [npm_test_rule()]
            }
        })),
    ]);
    script
}

/// Waits until the session's first turn shows an approval request that waits, and answers its id.
fn until_waiting(store: &SessionStore, session: &str) -> String {
    until_some(
        "an approval request that waits",
        Duration::from_secs(10),
        || {
            store
                .session(session)
                .expect("the session")
                .turns
                .first()
                .and_then(|first| {
                    first.items.iter().find_map(|item| match item {
                        Item::Approval {
                            id,
                            state: ApprovalState::Waiting,
                            ..
                        } => Some(id.clone()),
                        _ => None,
                    })
                })
        },
    )
}

/// Sends a message in another thread, answers the approval request it brings with `answer`, and
/// waits for the reply to end.
fn answer_while_replying(
    store: &Arc<SessionStore>,
    session: &str,
    prompt: &str,
    answer: Option<Answer>,
) {
    let replying = {
        let (store, session, prompt) = (Arc::clone(store), session.to_owned(), prompt.to_owned());
        std::thread::spawn(move || send(&store, &session, &prompt))
    };
    let waiting = until_waiting(store, session);
    match answer {
        Some(answer) => store.answer(session, &waiting, answer).expect("answered"),
        None => store.stop_turn(session).expect("stopped"),
    }
    joined("the reply to end", replying, Duration::from_secs(10));
}

fn approval_of(turn: &Turn) -> Item {
    turn.items
        .iter()
        .find(|item| matches!(item, Item::Approval { .. }))
        .cloned()
        .expect("an approval request")
}

#[test]
fn an_approval_request_shows_under_its_tool_call_and_allow_lets_the_tool_run() {
    let mut script = asks_to_run_the_tests();
    script.extend([
        Step::Expect(json!({
            "type": "control_response",
            "response": { "subtype": "success", "request_id": "r1", "response": { "behavior": "allow", "updatedInput": { "command": "npm test", "description": "Run the tests" } } }
        })),
        tool_result("toolu_1", "12 passed", false),
        success("The tests passed."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);

    answer_while_replying(&store, &session, "Run the tests", Some(Answer::Allow));

    scripted.assert_followed();
    let turn = turn(&store, &session, 0);
    assert_eq!(turn.status, TurnStatus::Done);
    assert_eq!(
        approval_of(&turn),
        Item::Approval {
            id: format!("{}-approval-r1", turn.id),
            tool_call_id: Some(format!("{}-toolu_1", turn.id)),
            action: ApprovalAction::RunCommand,
            subject: "npm test".into(),
            detail: Some("Run the tests".into()),
            rule: Some("Bash(npm test:*)".into()),
            folder: None,
            state: ApprovalState::Allowed,
        }
    );
    let allowed = scripted.written.lock().expect("written")[2].clone();
    assert!(
        allowed["response"]["response"]
            .get("updatedPermissions")
            .is_none(),
        "allowing once remembers nothing: {allowed}"
    );
    assert!(matches!(
        &turn.items[0],
        Item::ToolCall {
            status: ToolStatus::Done,
            ..
        }
    ));
}

#[test]
fn always_allow_hands_back_the_rule_claude_code_suggested() {
    let mut script = asks_to_run_the_tests();
    script.extend([
        Step::Expect(json!({
            "type": "control_response",
            "response": { "subtype": "success", "request_id": "r1", "response": { "behavior": "allow", "updatedPermissions": [npm_test_rule()] } }
        })),
        tool_result("toolu_1", "12 passed", false),
        success("The tests passed."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);

    answer_while_replying(&store, &session, "Run the tests", Some(Answer::AlwaysAllow));

    scripted.assert_followed();
    assert!(matches!(
        approval_of(&turn(&store, &session, 0)),
        Item::Approval {
            state: ApprovalState::AlwaysAllowed,
            ..
        }
    ));
}

#[test]
fn deny_refuses_and_stops_the_reply_and_the_next_message_is_answered() {
    let mut script = asks_to_run_the_tests();
    script.extend([
        Step::Expect(json!({
            "type": "control_response",
            "response": { "subtype": "success", "request_id": "r1", "response": { "behavior": "deny", "interrupt": true } }
        })),
        tool_result("toolu_1", "The person denied this.", true),
        Step::Play(json!({ "type": "result", "subtype": "error_during_execution", "is_error": true, "result": "" })),
        message("Do something else"),
        success("Done."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);

    answer_while_replying(&store, &session, "Run the tests", Some(Answer::Deny));
    send(&store, &session, "Do something else");

    scripted.assert_followed();
    let denied = turn(&store, &session, 0);
    assert_eq!(denied.status, TurnStatus::Stopped);
    assert!(matches!(
        approval_of(&denied),
        Item::Approval {
            state: ApprovalState::Denied,
            ..
        }
    ));
    assert!(
        !denied
            .items
            .iter()
            .any(|item| matches!(item, Item::Error { .. })),
        "a denial is not an error: {:#?}",
        denied.items
    );
    assert_eq!(turn(&store, &session, 1).status, TurnStatus::Done);
}

#[test]
fn archiving_while_claude_waits_answers_no_and_interrupts() {
    let mut script = asks_to_run_the_tests();
    script.extend([
        Step::Expect(json!({
            "type": "control_response",
            "response": { "subtype": "success", "request_id": "r1", "response": { "behavior": "deny" } }
        })),
        Step::Expect(json!({ "type": "control_request", "request": { "subtype": "interrupt" } })),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);
    let replying = {
        let (store, session) = (Arc::clone(&store), session.clone());
        std::thread::spawn(move || send(&store, &session, "Run the tests"))
    };

    until_waiting(&store, &session);
    store.set_archived(&session, true).expect("archived");
    joined("the reply to end", replying, Duration::from_secs(10));

    scripted.assert_followed();
    assert!(matches!(
        approval_of(&turn(&store, &session, 0)),
        Item::Approval {
            state: ApprovalState::Cancelled,
            ..
        }
    ));
}

#[test]
fn stopping_while_claude_waits_answers_no_and_interrupts() {
    let mut script = asks_to_run_the_tests();
    script.extend([
        Step::Expect(json!({
            "type": "control_response",
            "response": { "subtype": "success", "request_id": "r1", "response": { "behavior": "deny" } }
        })),
        Step::Expect(json!({ "type": "control_request", "request": { "subtype": "interrupt" } })),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);

    answer_while_replying(&store, &session, "Run the tests", None);

    scripted.assert_followed();
    let stopped = turn(&store, &session, 0);
    assert_eq!(stopped.status, TurnStatus::Stopped);
    assert!(matches!(
        approval_of(&stopped),
        Item::Approval {
            state: ApprovalState::Cancelled,
            ..
        }
    ));
}

#[test]
fn a_request_claude_code_gives_up_on_is_cancelled() {
    let mut script = asks_to_run_the_tests();
    script.extend([
        Step::Play(json!({ "type": "control_cancel_request", "request_id": "r1" })),
        success("Never mind."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Run the tests");

    scripted.assert_followed();
    let turn = turn(&store, &session, 0);
    assert_eq!(turn.status, TurnStatus::Done);
    assert!(matches!(
        approval_of(&turn),
        Item::Approval {
            state: ApprovalState::Cancelled,
            ..
        }
    ));
}

/// What an approval request for `tool` with `input` says, in a project at `folder`.
fn described(folder: &Path, tool: &str, input: &Value) -> Item {
    described_with(folder, tool, input, &json!({}))
}

/// As [`described`], with more of the request's fields, such as why Claude Code asks.
fn described_with(folder: &Path, tool: &str, input: &Value, more: &Value) -> Item {
    let mut request = json!({ "subtype": "can_use_tool", "tool_name": tool, "input": input, "tool_use_id": "toolu_1" });
    for (name, value) in more.as_object().into_iter().flatten() {
        request[name] = value.clone();
    }
    let mut script = handshake();
    script.extend([
        message("Change it"),
        Step::Play(json!({
            "type": "control_request",
            "request_id": "r1",
            "request": request
        })),
        Step::Play(json!({ "type": "control_cancel_request", "request_id": "r1" })),
        success("Never mind."),
    ]);
    let (_scripted, driver) = claude(vec![Ok(script)]);
    let store = store_in(folder, &driver);
    let session = claude_session(&store);
    send(&store, &session, "Change it");
    approval_of(&turn(&store, &session, 0))
}

/// Why Claude Code asks about a path outside the session's folders (ADR 0078).
fn outside_the_folders() -> Value {
    json!({
        "decision_reason": "Path is outside allowed working directories",
        "decision_reason_type": "workingDir"
    })
}

/// The folder Allow and add folder would add, for a request.
fn offered_folder(item: &Item) -> Option<String> {
    match item {
        Item::Approval { folder, .. } => folder.clone(),
        _ => None,
    }
}

#[test]
fn a_request_outside_the_folders_names_the_folder_that_holds_the_path() {
    let project = tempfile::tempdir().expect("a project");
    let outside = tempfile::tempdir().expect("a folder outside");
    let deep = outside.path().join("deep");
    std::fs::create_dir_all(&deep).expect("made");
    std::fs::write(deep.join("b.txt"), "b").expect("written");
    let at = |path: &Path| path.display().to_string();
    let asked = |tool: &str, input: &Value| {
        offered_folder(&described_with(
            project.path(),
            tool,
            input,
            &outside_the_folders(),
        ))
    };

    // A file means the folder that holds it.
    assert_eq!(
        asked("Read", &json!({ "file_path": at(&deep.join("b.txt")) })),
        Some(at(&deep))
    );
    // A new file in a new folder means the nearest folder that is there.
    assert_eq!(
        asked(
            "Write",
            &json!({ "file_path": at(&deep.join("new").join("n.txt")), "content": "hi" })
        ),
        Some(at(&deep))
    );
    // A folder is that folder.
    assert_eq!(
        asked("Glob", &json!({ "pattern": "*.txt", "path": at(&deep) })),
        Some(at(&deep))
    );
    assert_eq!(
        asked(
            "Grep",
            &json!({ "pattern": "b", "path": at(outside.path()) })
        ),
        Some(at(outside.path()))
    );
    // A folder on another computer is never offered.
    assert_eq!(
        asked("Read", &json!({ "file_path": r"\\server\share\notes.txt" })),
        None
    );
}

#[test]
fn a_request_for_another_reason_or_with_no_path_names_no_folder() {
    let project = tempfile::tempdir().expect("a project");
    let outside = tempfile::tempdir().expect("a folder outside");
    let file = outside.path().join("b.txt").display().to_string();

    // Claude Code asks for another reason.
    let read = described(project.path(), "Read", &json!({ "file_path": file }));
    assert_eq!(offered_folder(&read), None);
    // Bash says only which path it blocked, with no reason.
    let bash = described_with(
        project.path(),
        "Bash",
        &json!({ "command": format!("ls {}", outside.path().display()) }),
        &json!({ "blocked_path": outside.path().display().to_string() }),
    );
    assert_eq!(offered_folder(&bash), None);
    // A tool with no path in its input.
    let fetch = described_with(
        project.path(),
        "WebFetch",
        &json!({ "url": "https://example.com" }),
        &outside_the_folders(),
    );
    assert_eq!(offered_folder(&fetch), None);
}

#[test]
fn an_approval_request_says_what_claude_wants_to_do_with_a_file() {
    let project = tempfile::tempdir().expect("a folder");
    std::fs::write(project.path().join("notes.txt"), "old").expect("a file");
    let at = |name: &str| project.path().join(name).display().to_string();

    let edit = described(
        project.path(),
        "Edit",
        &json!({ "file_path": at("lib.rs"), "old_string": "let a = 1;\nlet b = 2;", "new_string": "let a = 1;\nlet b = 3;" }),
    );
    let created = described(
        project.path(),
        "Write",
        &json!({ "file_path": at("new.txt"), "content": "hello" }),
    );
    let replaced = described(
        project.path(),
        "Write",
        &json!({ "file_path": at("notes.txt"), "content": "new" }),
    );
    let fetched = described(
        project.path(),
        "WebFetch",
        &json!({ "url": "https://example.com/a", "prompt": "Summarize" }),
    );

    assert!(
        matches!(
            edit,
            Item::Approval { action: ApprovalAction::EditFile, ref subject, detail: Some(ref detail), .. }
                if subject == "lib.rs" && detail == "- let a = 1;\n- let b = 2;\n+ let a = 1;\n+ let b = 3;"
        ),
        "{edit:#?}"
    );
    assert!(
        matches!(
            created,
            Item::Approval { action: ApprovalAction::CreateFile, ref subject, detail: Some(ref detail), .. }
                if subject == "new.txt" && detail == "hello"
        ),
        "{created:#?}"
    );
    assert!(
        matches!(
            replaced,
            Item::Approval { action: ApprovalAction::EditFile, ref subject, .. } if subject == "notes.txt"
        ),
        "{replaced:#?}"
    );
    assert!(
        matches!(
            fetched,
            Item::Approval { action: ApprovalAction::OpenPage, ref subject, .. } if subject == "https://example.com/a"
        ),
        "{fetched:#?}"
    );
}

#[test]
fn an_approval_request_for_many_edits_shows_the_first_lines_and_marks_the_rest_left_out() {
    let project = tempfile::tempdir().expect("a folder");
    let file = project.path().join("lib.rs").display().to_string();
    let edits: Vec<Value> = (0..5000)
        .map(|n| json!({ "old_string": format!("let a{n} = 1;"), "new_string": format!("let a{n} = 2;") }))
        .collect();

    let edit = described(
        project.path(),
        "MultiEdit",
        &json!({ "file_path": file, "edits": edits }),
    );

    let Item::Approval {
        action: ApprovalAction::EditFile,
        subject,
        detail: Some(detail),
        ..
    } = edit
    else {
        panic!("an edit with details: {edit:#?}");
    };
    assert_eq!(subject, "lib.rs");
    let lines: Vec<&str> = detail.lines().collect();
    assert_eq!(lines.len(), 41, "{detail}");
    assert_eq!(
        &lines[..4],
        [
            "- let a0 = 1;",
            "+ let a0 = 2;",
            "- let a1 = 1;",
            "+ let a1 = 2;"
        ]
    );
    assert_eq!(lines[39], "+ let a19 = 2;");
    assert_eq!(lines[40], "…");
}

#[test]
fn a_request_arden_code_does_not_serve_is_answered_with_an_error() {
    let mut script = handshake();
    script.extend([
        message("Hello"),
        Step::Play(json!({ "type": "control_request", "request_id": "r1", "request": { "subtype": "hook_callback", "callback_id": "h" } })),
        Step::Expect(json!({ "type": "control_response", "response": { "subtype": "error", "request_id": "r1" } })),
        success("Hello."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Hello");

    scripted.assert_followed();
    assert_eq!(turn(&store, &session, 0).status, TurnStatus::Done);
}

#[test]
fn a_claude_code_that_ends_in_the_middle_fails_the_reply_and_the_next_message_starts_another() {
    let mut first = handshake();
    first.extend([
        message("Hello"),
        assistant("msg_1", &json!([{ "type": "text", "text": "Starting" }])),
        Step::End,
    ]);
    let mut second = handshake();
    second.extend([message("Again"), success("Hello again.")]);
    let (scripted, driver) = claude(vec![Ok(first), Ok(second)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Hello");
    send(&store, &session, "Again");

    scripted.assert_followed();
    let failed = turn(&store, &session, 0);
    assert_eq!(failed.status, TurnStatus::Failed);
    assert!(failed.items.iter().any(|item| matches!(
        item,
        Item::Error {
            code: Some(ErrorCode::ClaudeStopped),
            ..
        }
    )));
    assert_eq!(turn(&store, &session, 1).status, TurnStatus::Done);
    assert_eq!(scripted.starts.lock().expect("starts").len(), 2);
}

#[test]
fn a_sessions_messages_go_to_one_claude_code_in_its_project_with_a_conversation_of_its_own() {
    let mut script = handshake();
    script.extend([
        message("First"),
        success("One."),
        asks_for_context(),
        message("Second"),
        success("Two."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "First");
    send(&store, &session, "Second");

    scripted.assert_followed();
    assert_eq!(turn(&store, &session, 1).status, TurnStatus::Done);
    let starts = scripted.starts.lock().expect("starts");
    assert_eq!(starts.len(), 1, "one Claude Code for the session");
    assert_eq!(starts[0].folder, Path::new(FOLDER));
    let Conversation::New(id) = &starts[0].conversation else {
        panic!("a new conversation: {:?}", starts[0].conversation);
    };
    assert!(uuid::Uuid::parse_str(id).is_ok(), "{id} is a UUID");
}

/// A script that answers one message.
fn answers(prompt: &str, reply: &str) -> Vec<Step> {
    let mut script = handshake();
    script.extend([message(prompt), success(reply)]);
    script
}

/// The conversation each start was asked for.
fn conversations(scripted: &Scripted) -> Vec<Conversation> {
    scripted
        .starts
        .lock()
        .expect("starts")
        .iter()
        .map(|start| start.conversation.clone())
        .collect()
}

#[test]
fn claude_code_starts_with_the_session_s_model_and_keeps_running_while_it_stays() {
    let mut script = answers("First", "One.");
    script.extend([asks_for_context(), message("Second"), success("Two.")]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);
    store
        .set_model(&session, Some(Model::new("opus")))
        .expect("chosen");

    send(&store, &session, "First");
    send(&store, &session, "Second");

    scripted.assert_followed();
    let starts = scripted.starts.lock().expect("starts");
    assert_eq!(starts.len(), 1, "the same Claude Code answers both");
    assert_eq!(starts[0].model, Some(Model::new("opus")));
}

#[test]
fn a_new_effort_starts_claude_code_again_with_it() {
    let (scripted, driver) = claude(vec![
        Ok(answers("First", "One.")),
        Ok(answers("Second", "Two.")),
    ]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "First");
    store
        .set_effort(&session, Some(Effort::Max))
        .expect("changed");
    send(&store, &session, "Second");

    scripted.assert_followed();
    let starts = scripted.starts.lock().expect("starts");
    assert_eq!(
        starts.iter().map(|start| start.effort).collect::<Vec<_>>(),
        [None, Some(Effort::Max)]
    );
    assert!(matches!(starts[1].conversation, Conversation::Resume(_)));
}

/// A folder of the person's, trusted as a project of `store`, for a session to add (ADR 0074).
fn trusted_folder(store: &SessionStore) -> (tempfile::TempDir, String) {
    let folder = tempfile::tempdir().expect("a temporary folder");
    let project = store.open_folder(folder.path()).expect("a project");
    store.trust_project(&project.id).expect("trusted");
    (folder, project.id)
}

#[test]
fn an_added_folder_starts_claude_code_again_with_it_in_the_same_conversation() {
    let (scripted, driver) = claude(vec![
        Ok(answers("First", "One.")),
        Ok(answers("Second", "Two.")),
    ]);
    let store = store(&driver);
    let session = claude_session(&store);
    let (folder, project) = trusted_folder(&store);

    send(&store, &session, "First");
    store.add_folder(&session, &project).expect("added");
    send(&store, &session, "Second");

    scripted.assert_followed();
    let starts = scripted.starts.lock().expect("starts");
    assert_eq!(
        starts
            .iter()
            .map(|start| start.added_folders.clone())
            .collect::<Vec<_>>(),
        [Vec::new(), vec![folder.path().to_path_buf()]]
    );
    assert!(matches!(starts[1].conversation, Conversation::Resume(_)));
}

/// Claude Code asks to read a file outside the session's folders (ADR 0078).
fn asks_to_read_outside(file: &Path) -> Vec<Step> {
    let mut script = handshake();
    script.extend([
        message("Read my notes"),
        Step::Play(json!({
            "type": "control_request",
            "request_id": "r1",
            "request": {
                "subtype": "can_use_tool",
                "tool_name": "Read",
                "input": { "file_path": file.display().to_string() },
                "tool_use_id": "toolu_1",
                "decision_reason": "Path is outside allowed working directories",
                "decision_reason_type": "workingDir"
            }
        })),
    ]);
    script
}

/// What Claude Code expects when the person allows, adding `folder` or not.
fn allowed(folder: Option<&Path>) -> Step {
    let mut answer = json!({ "behavior": "allow" });
    if let Some(folder) = folder {
        answer["updatedPermissions"] = json!([{
            "type": "addDirectories",
            "directories": [folder.display().to_string()],
            "destination": "session"
        }]);
    }
    Step::Expect(json!({
        "type": "control_response",
        "response": { "subtype": "success", "request_id": "r1", "response": answer }
    }))
}

/// A folder outside the session's project, with a file in it.
fn folder_with_notes() -> (tempfile::TempDir, PathBuf) {
    let folder = tempfile::tempdir().expect("a folder");
    let notes = folder.path().join("notes.txt");
    std::fs::write(&notes, "Buy milk").expect("written");
    (folder, notes)
}

#[test]
fn allow_and_add_folder_gives_claude_the_folder_at_once_and_at_every_start_after() {
    let (outside, notes) = folder_with_notes();
    let mut script = asks_to_read_outside(&notes);
    script.extend([
        allowed(Some(outside.path())),
        tool_result("toolu_1", "Buy milk", false),
        success("Your notes say: buy milk."),
        asks_for_context(),
        message("Thanks"),
        success("You're welcome."),
    ]);
    let (scripted, driver) = claude(vec![
        Ok(script),
        Ok(answers("After a restart", "Still here.")),
    ]);
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);
    let project = store.open_folder(outside.path()).expect("a project");
    store.trust_project(&project.id).expect("trusted");

    answer_while_replying(
        &store,
        &session,
        "Read my notes",
        Some(Answer::AllowAndAddFolder),
    );
    // Claude Code has the folder already, so it carries on with no restart.
    send(&store, &session, "Thanks");
    store.restart_agent(&session).expect("ended");
    send(&store, &session, "After a restart");

    scripted.assert_followed();
    assert!(matches!(
        approval_of(&turn(&store, &session, 0)),
        Item::Approval {
            state: ApprovalState::AllowedAndAddedFolder,
            ..
        }
    ));
    let held = store.session(&session).expect("the session");
    assert_eq!(held.added_folders, [outside.path().display().to_string()]);
    assert!(
        held.turns
            .iter()
            .flat_map(|turn| &turn.items)
            .all(|item| !matches!(item, Item::Folders { .. })),
        "no reply says the folder was added: it worked at once"
    );
    let starts = scripted.starts.lock().expect("starts");
    assert_eq!(
        starts
            .iter()
            .map(|start| start.added_folders.clone())
            .collect::<Vec<_>>(),
        [Vec::new(), vec![outside.path().to_path_buf()]]
    );
}

#[test]
fn a_folder_not_trusted_is_not_added_and_the_request_still_waits() {
    let (outside, notes) = folder_with_notes();
    let mut script = asks_to_read_outside(&notes);
    script.extend([
        allowed(None),
        tool_result("toolu_1", "Buy milk", false),
        success("Your notes say: buy milk."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);
    store.open_folder(outside.path()).expect("a project");

    let replying = {
        let (store, session) = (Arc::clone(&store), session.clone());
        std::thread::spawn(move || send(&store, &session, "Read my notes"))
    };
    let waiting = until_waiting(&store, &session);
    assert!(matches!(
        store.answer(&session, &waiting, Answer::AllowAndAddFolder),
        Err(StoreError::NotTrusted)
    ));
    store
        .answer(&session, &waiting, Answer::Allow)
        .expect("allowed");
    joined("the reply to end", replying, Duration::from_secs(10));

    scripted.assert_followed();
    assert!(
        store
            .session(&session)
            .expect("the session")
            .added_folders
            .is_empty()
    );
}

#[test]
fn a_folder_the_session_has_already_is_given_to_claude_and_listed_once() {
    let (outside, notes) = folder_with_notes();
    let mut script = asks_to_read_outside(&notes);
    script.extend([
        allowed(Some(outside.path())),
        tool_result("toolu_1", "Buy milk", false),
        success("Your notes say: buy milk."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);
    let project = store.open_folder(outside.path()).expect("a project");
    store.trust_project(&project.id).expect("trusted");
    store.add_folder(&session, &project.id).expect("added");

    answer_while_replying(
        &store,
        &session,
        "Read my notes",
        Some(Answer::AllowAndAddFolder),
    );

    scripted.assert_followed();
    assert_eq!(
        store.session(&session).expect("the session").added_folders,
        [outside.path().display().to_string()]
    );
}

#[test]
fn a_session_moved_to_another_folder_carries_on_its_conversation_there() {
    let (scripted, driver) = claude(vec![
        Ok(answers("First", "One.")),
        Ok(answers("Second", "Two.")),
    ]);
    let store = store(&driver);
    let session = claude_session(&store);
    let (folder, project) = trusted_folder(&store);

    send(&store, &session, "First");
    store.move_to_folder(&session, &project).expect("moved");
    send(&store, &session, "Second");

    scripted.assert_followed();
    let starts = scripted.starts.lock().expect("starts");
    assert_eq!(
        starts
            .iter()
            .map(|start| start.folder.clone())
            .collect::<Vec<_>>(),
        [Path::new(FOLDER).to_path_buf(), folder.path().to_path_buf()]
    );
    let Conversation::New(first) = &starts[0].conversation else {
        panic!("a new conversation first: {:?}", starts[0].conversation);
    };
    assert_eq!(starts[1].conversation, Conversation::Resume(first.clone()));
}

#[test]
fn an_added_folder_that_is_not_there_is_left_out_of_claude_code_s_start() {
    let (scripted, driver) = claude(vec![Ok(answers("First", "One."))]);
    let store = store(&driver);
    let session = claude_session(&store);
    let (here, here_project) = trusted_folder(&store);
    let (gone, gone_project) = trusted_folder(&store);
    store.add_folder(&session, &here_project).expect("added");
    store.add_folder(&session, &gone_project).expect("added");
    drop(gone);

    send(&store, &session, "First");

    scripted.assert_followed();
    let starts = scripted.starts.lock().expect("starts");
    assert_eq!(starts[0].added_folders, [here.path().to_path_buf()]);
}

#[test]
fn a_new_model_starts_claude_code_again_in_the_same_conversation() {
    let (scripted, driver) = claude(vec![
        Ok(answers("First", "One.")),
        Ok(answers("Second", "Two.")),
    ]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "First");
    store
        .set_model(&session, Some(Model::new("sonnet")))
        .expect("changed");
    send(&store, &session, "Second");

    scripted.assert_followed();
    assert_eq!(turn(&store, &session, 1).status, TurnStatus::Done);
    let starts = scripted.starts.lock().expect("starts");
    assert_eq!(
        starts
            .iter()
            .map(|start| start.model.clone())
            .collect::<Vec<_>>(),
        [None, Some(Model::new("sonnet"))]
    );
    let [Conversation::New(first), Conversation::Resume(second)] =
        [&starts[0].conversation, &starts[1].conversation].map(Clone::clone)
    else {
        panic!("a new conversation, then the same one carried on");
    };
    assert_eq!(first, second);
}

#[test]
fn a_session_whose_claude_code_ended_carries_on_its_conversation_in_the_next() {
    let (scripted, driver) = claude(vec![
        Ok(answers("First", "One.")),
        Ok(answers("Second", "Two.")),
    ]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "First");
    // Archiving or deleting the session ends its Claude Code.
    driver.end(&session);
    send(&store, &session, "Second");

    scripted.assert_followed();
    assert_eq!(turn(&store, &session, 1).status, TurnStatus::Done);
    let conversations = conversations(&scripted);
    let [Conversation::New(first), Conversation::Resume(second)] = &conversations[..] else {
        panic!("a new conversation, then the same one carried on: {conversations:?}");
    };
    assert_eq!(first, second);
}

#[test]
fn a_conversation_claude_code_cannot_find_goes_on_in_a_new_one_and_the_reply_says_so() {
    let (scripted, driver) = claude(vec![
        Ok(answers("First", "One.")),
        // Claude Code ends at once when it has no such conversation.
        Ok(vec![Step::End]),
        Ok(answers("Second", "Two.")),
        Ok(answers("Third", "Three.")),
    ]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "First");
    driver.end(&session);
    send(&store, &session, "Second");
    driver.end(&session);
    send(&store, &session, "Third");

    scripted.assert_followed();
    let second = turn(&store, &session, 1);
    assert_eq!(second.status, TurnStatus::Done);
    assert!(matches!(
        &second.items[0],
        Item::Status {
            kind: StatusKind::NewConversation,
            ..
        }
    ));
    assert!(
        !turn(&store, &session, 2)
            .items
            .iter()
            .any(|item| matches!(item, Item::Status { .. })),
        "the new conversation carries on as usual"
    );
    let conversations = conversations(&scripted);
    let [
        Conversation::New(lost),
        Conversation::Resume(missing),
        Conversation::New(replacement),
        Conversation::Resume(carried),
    ] = &conversations[..]
    else {
        panic!("{conversations:?}");
    };
    assert_eq!(lost, missing);
    assert_ne!(lost, replacement);
    assert_eq!(replacement, carried);
}

#[test]
fn a_claude_code_with_nothing_to_do_for_a_while_is_ended() {
    let scripted = Arc::new(Scripted::new(vec![
        Ok(answers("First", "One.")),
        Ok(answers("Second", "Two.")),
    ]));
    let driver = Arc::new(ClaudeDriver::with_idle_end(
        scripted.clone(),
        Duration::from_millis(40),
    ));
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "First");
    assert!(driver.idle_sweep_since(Instant::now() + twice_the_idle_end()));
    send(&store, &session, "Second");

    scripted.assert_followed();
    assert!(matches!(
        &conversations(&scripted)[..],
        [Conversation::New(_), Conversation::Resume(_)]
    ));
}

#[test]
fn a_reply_that_takes_longer_than_the_idle_end_keeps_its_claude_code() {
    let mut script = handshake();
    script.extend([
        message("Take your time"),
        Step::Play(json!({ "type": "system", "subtype": "status" })),
    ]);
    let (scripted, driver) = {
        let scripted = Arc::new(Scripted::new(vec![Ok(script)]));
        let driver = ClaudeDriver::with_idle_end(scripted.clone(), Duration::from_millis(40));
        (scripted, Arc::new(driver))
    };
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);
    let replying = {
        let (store, session) = (Arc::clone(&store), session.clone());
        std::thread::spawn(move || send(&store, &session, "Take your time"))
    };

    // After the idle end, and a look by the idle sweeper, the reply still runs: its Claude Code is
    // still there to stop.
    assert!(driver.idle_sweep_since(Instant::now() + twice_the_idle_end()));
    store.stop_turn(&session).expect("stopped");
    joined("the reply to end", replying, Duration::from_secs(10));

    scripted.assert_followed();
    until_some(
        "the stop to reach the same Claude Code",
        Duration::from_secs(5),
        || {
            scripted
                .written
                .lock()
                .expect("written")
                .iter()
                .any(|frame| frame["request"]["subtype"] == "interrupt")
                .then_some(())
        },
    );
}

#[test]
fn a_claude_code_that_cannot_start_fails_the_reply_with_what_to_do() {
    for (problem, code) in [
        (LaunchError::NotInstalled, ErrorCode::ClaudeNotInstalled),
        (
            LaunchError::TooOld("2.1.100".into()),
            ErrorCode::ClaudeTooOld,
        ),
        (LaunchError::NpmWrapperOnly, ErrorCode::ClaudeNpmWrapper),
        (
            LaunchError::Failed("access denied".into()),
            ErrorCode::ClaudeStopped,
        ),
    ] {
        let (_scripted, driver) = claude(vec![Err(problem.clone())]);
        let store = store(&driver);
        let session = claude_session(&store);

        send(&store, &session, "Hello");

        let turn = turn(&store, &session, 0);
        assert_eq!(turn.status, TurnStatus::Failed, "{problem:?}");
        assert!(
            matches!(&turn.items[..], [Item::Error { code: Some(found), .. }] if *found == code),
            "{problem:?}: {:?}",
            turn.items
        );
    }
}

#[test]
fn a_claude_code_that_refuses_to_start_the_conversation_is_not_understood() {
    let script = vec![
        Step::Expect(json!({ "type": "control_request", "request": { "subtype": "initialize" } })),
        Step::Answer(
            json!({ "type": "control_response", "response": { "subtype": "error", "error": "unknown request" } }),
        ),
    ];
    let (_scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Hello");

    assert!(matches!(
        &turn(&store, &session, 0).items[..],
        [Item::Error {
            code: Some(ErrorCode::ClaudeNotUnderstood),
            ..
        }]
    ));
}

#[test]
fn a_subagents_own_steps_are_not_shown() {
    let mut script = handshake();
    script.extend([
        message("Look around"),
        assistant(
            "msg_1",
            &json!([{ "type": "tool_use", "id": "toolu_1", "name": "Task", "input": { "description": "Explore the code", "prompt": "Find the parser." } }]),
        ),
        Step::Play(json!({
            "type": "assistant",
            "message": { "id": "msg_sub", "role": "assistant", "content": [{ "type": "tool_use", "id": "toolu_sub", "name": "Grep", "input": { "pattern": "fn" } }] },
            "parent_tool_use_id": "toolu_1",
            "session_id": "c1"
        })),
        tool_result("toolu_1", "Found 3 places.", false),
        success("Done."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Look around");

    scripted.assert_followed();
    let items = turn(&store, &session, 0).items;
    assert_eq!(items.len(), 1, "{items:#?}");
    assert!(matches!(
        &items[0],
        Item::ToolCall { name, input, status: ToolStatus::Done, .. } if name == "Task" && input == "Explore the code"
    ));
}

#[test]
fn a_line_that_is_not_a_frame_is_skipped() {
    let mut script = handshake();
    script.extend([
        message("Hello"),
        Step::PlayLine("Warning: a plugin wrote to standard output".into()),
        assistant("msg_1", &json!([{ "type": "text", "text": "Hello." }])),
        success("Hello."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Hello");

    scripted.assert_followed();
    let turn = turn(&store, &session, 0);
    assert_eq!(turn.status, TurnStatus::Done);
    assert_eq!(texts(&turn), vec![("text", "Hello.".to_owned())]);
}

/// Waits until the session's first turn has text, as the person sees it stream.
fn until_text(store: &SessionStore, session: &str) {
    until_some("the reply to start", Duration::from_secs(10), || {
        store
            .session(session)
            .expect("the session")
            .turns
            .first()
            .is_some_and(|first| !texts(first).is_empty())
            .then_some(())
    });
}

#[test]
fn stopping_interrupts_claude_and_the_late_frames_of_the_stopped_reply_change_nothing() {
    let mut script = handshake();
    script.extend([
        message("Write a lot"),
        stream(&json!({ "type": "message_start", "message": { "id": "msg_1" } })),
        stream(&json!({ "type": "content_block_start", "index": 0, "content_block": { "type": "text", "text": "" } })),
        stream(&json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "Once upon " } })),
        Step::Expect(json!({ "type": "control_request", "request": { "subtype": "interrupt" } })),
        Step::Answer(json!({ "type": "control_response", "response": { "subtype": "success", "response": { "still_queued": [] } } })),
        stream(&json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "a time" } })),
        Step::Play(json!({ "type": "result", "subtype": "error_during_execution", "is_error": true, "result": "" })),
        message("Next"),
        assistant("msg_2", &json!([{ "type": "text", "text": "Two." }])),
        success("Two."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);
    let replying = {
        let (store, session) = (Arc::clone(&store), session.clone());
        std::thread::spawn(move || send(&store, &session, "Write a lot"))
    };
    until_text(&store, &session);

    store.stop_turn(&session).expect("stopped");
    let events = joined("the reply to end", replying, Duration::from_secs(10));

    assert!(matches!(events.last(), Some(TurnEvent::Stopped { .. })));
    let stopped = turn(&store, &session, 0);
    assert_eq!(stopped.status, TurnStatus::Stopped);
    assert_eq!(texts(&stopped), vec![("text", "Once upon ".to_owned())]);

    send(&store, &session, "Next");

    scripted.assert_followed();
    assert_eq!(
        texts(&turn(&store, &session, 0)),
        vec![("text", "Once upon ".to_owned())],
        "the stopped reply's late frames changed nothing"
    );
    let next = turn(&store, &session, 1);
    assert_eq!(next.status, TurnStatus::Done);
    assert_eq!(texts(&next), vec![("text", "Two.".to_owned())]);
    assert_eq!(
        scripted.starts.lock().expect("starts").len(),
        1,
        "the same Claude Code"
    );
}

#[test]
fn a_stop_that_comes_after_claude_finished_does_not_stop_the_next_reply() {
    let mut script = handshake();
    script.extend([
        message("First"),
        success("One."),
        asks_for_context(),
        message("Second"),
        assistant("msg_2", &json!([{ "type": "text", "text": "Two." }])),
        success("Two."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "First");
    // Too late: the reply is over, so there is nothing to stop.
    store.stop_turn(&session).expect("nothing to stop");
    send(&store, &session, "Second");

    scripted.assert_followed();
    assert_eq!(turn(&store, &session, 1).status, TurnStatus::Done);
}

/// The steps of a start in which Claude Code answers `initialize` with its commands and models.
fn handshake_listing(commands: &Value, models: &Value) -> Vec<Step> {
    vec![
        Step::Expect(json!({ "type": "control_request", "request": { "subtype": "initialize" } })),
        Step::Answer(json!({
            "type": "control_response",
            "response": { "subtype": "success", "response": { "commands": commands, "models": models } }
        })),
    ]
}

fn listed_commands() -> Value {
    json!([
        { "name": "compact", "description": "Free up context", "argumentHint": "", "builtin": true },
        { "name": "mattpocock-skills:tdd", "description": "TDD", "argumentHint": "", "aliases": ["tdd"] }
    ])
}

fn listed_models() -> Value {
    json!([
        { "value": "opus", "displayName": "Opus 5.5", "description": "d", "supportsEffort": true, "supportedEffortLevels": ["low", "high"] },
        { "value": "claude-opus-4-8", "displayName": "Opus 4.8", "description": "older" }
    ])
}

#[test]
fn the_driver_keeps_the_commands_and_models_claude_code_lists_and_the_commands_it_lists_again() {
    let mut script = handshake_listing(&listed_commands(), &listed_models());
    script.extend([
        message("Hello"),
        Step::Play(json!({
            "type": "system", "subtype": "commands_changed", "session_id": "c1",
            "commands": [{ "name": "compact", "description": "Free up context", "argumentHint": "", "builtin": true }]
        })),
        Step::Play(json!({
            "type": "system", "subtype": "init", "session_id": "c1",
            "terminal_slash_commands": ["doctor", "color"]
        })),
        success("Hi."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);
    assert!(
        driver.catalog_in(Path::new(FOLDER)).is_empty(),
        "nothing is known before Claude Code has said it"
    );

    send(&store, &session, "Hello");

    scripted.assert_followed();
    let catalog = driver.catalog_in(Path::new(FOLDER));
    assert_eq!(
        catalog
            .commands
            .iter()
            .map(|c| c.name.as_str())
            .collect::<Vec<_>>(),
        ["compact"],
        "the later list replaces the first"
    );
    assert_eq!(
        catalog
            .models
            .iter()
            .map(|m| m.value.as_str())
            .collect::<Vec<_>>(),
        ["opus", "claude-opus-4-8"]
    );
    assert_eq!(catalog.terminal_commands, ["doctor", "color"]);
}

#[test]
fn a_new_claude_code_started_to_hear_the_lists_sends_no_message_and_is_let_go() {
    let mut script = handshake_listing(&listed_commands(), &listed_models());
    script.push(Step::Play(json!({
        "type": "system", "subtype": "commands_changed", "session_id": "c1",
        "commands": [{ "name": "compact", "description": "", "argumentHint": "" }, { "name": "tdd", "description": "", "argumentHint": "" }, { "name": "loop", "description": "", "argumentHint": "" }]
    })));
    script.push(Step::LetGo);
    let (scripted, driver) = claude(vec![Ok(script)]);

    let catalog = driver.warm_with(Path::new(FOLDER), Duration::from_millis(150));

    scripted.assert_followed();
    assert_eq!(
        catalog.commands.len(),
        3,
        "the push that came after the answer was heard"
    );
    assert_eq!(catalog.models.len(), 2);
    let written = scripted.written.lock().expect("written");
    assert!(
        written.iter().all(|frame| frame["type"] != "user"),
        "no message was sent: {written:?}"
    );
    assert_eq!(scripted.starts.lock().expect("starts").len(), 1);
}

#[test]
fn the_lists_are_heard_once_and_not_while_they_are_being_heard() {
    let held = Arc::new(std::sync::Barrier::new(2));
    let mut script = handshake_listing(&listed_commands(), &listed_models());
    // The first start is held after `initialize`, before it answers with the lists.
    script.insert(1, Step::Wait(Arc::clone(&held)));
    let second = handshake_listing(&listed_commands(), &listed_models());
    let (scripted, driver) = claude(vec![Ok(script), Ok(second)]);

    thread::scope(|scope| {
        let first = scope.spawn(|| {
            driver.ensure_catalog_with(Path::new(FOLDER), Duration::from_millis(100));
        });
        let deadline = Instant::now() + Duration::from_secs(5);
        while scripted.starts.lock().expect("starts").is_empty() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(5));
        }
        // Asked again while the first is still listening, with nothing heard yet.
        assert!(driver.catalog_in(Path::new(FOLDER)).is_empty());
        driver.ensure_catalog_with(Path::new(FOLDER), Duration::from_millis(100));
        held.wait();
        first.join().expect("the first listing");
    });

    assert_eq!(
        scripted.starts.lock().expect("starts").len(),
        1,
        "the second call did not start another Claude Code while the first listened"
    );
    assert_eq!(driver.catalog_in(Path::new(FOLDER)).models.len(), 2);
}

#[test]
fn each_projects_commands_are_heard_in_its_own_folder_and_kept_apart() {
    let billing = Path::new(r"C:\Work\billing");
    let website = Path::new(r"C:\Work\website");
    let website_commands = json!([
        { "name": "compact", "description": "Free up context", "argumentHint": "", "builtin": true },
        { "name": "deploy-site", "description": "The website's own", "argumentHint": "" }
    ]);
    let (scripted, driver) = claude(vec![
        Ok(handshake_listing(&listed_commands(), &listed_models())),
        Ok(handshake_listing(&website_commands, &listed_models())),
    ]);

    driver.ensure_catalog_with(billing, Duration::from_millis(50));
    assert!(
        driver.catalog_in(website).is_empty(),
        "billing's commands are not the website's"
    );
    driver.ensure_catalog_with(website, Duration::from_millis(50));

    let names = |folder: &Path| -> Vec<String> {
        driver
            .catalog_in(folder)
            .commands
            .into_iter()
            .map(|command| command.name)
            .collect()
    };
    assert!(names(billing).contains(&"mattpocock-skills:tdd".to_owned()));
    assert!(!names(billing).contains(&"deploy-site".to_owned()));
    assert!(names(website).contains(&"deploy-site".to_owned()));
    let starts = scripted.starts.lock().expect("starts");
    assert_eq!(starts.len(), 2);
    assert_eq!(starts[1].folder, website);
}

#[test]
fn without_claude_code_the_lists_stay_empty() {
    let (_scripted, driver) = claude(vec![Err(LaunchError::NotInstalled)]);

    let catalog = driver.warm_with(Path::new(FOLDER), Duration::from_millis(50));

    assert!(catalog.is_empty());
}

#[test]
fn a_claude_code_that_lists_nothing_is_not_asked_again_and_again() {
    let script = handshake();
    let (scripted, driver) = claude(vec![Ok(script), Ok(handshake())]);

    driver.ensure_catalog_with(Path::new(FOLDER), Duration::from_millis(50));
    driver.ensure_catalog_with(Path::new(FOLDER), Duration::from_millis(50));
    driver.ensure_catalog_with(Path::new(FOLDER), Duration::from_millis(50));

    assert_eq!(
        scripted.starts.lock().expect("starts").len(),
        1,
        "once for each start of Arden Code"
    );
    assert!(driver.catalog_in(Path::new(FOLDER)).is_empty());
}

#[test]
fn a_new_conversation_that_claude_code_starts_is_the_one_carried_on_after_a_restart() {
    let mut first = handshake();
    first.extend([
        message("Accept the plan"),
        Step::Play(json!({
            "type": "conversation_reset", "new_conversation_id": "11111111-1111-4111-8111-111111111111",
            "trigger": "plan_mode_exit", "session_id": "c1"
        })),
        success("Done."),
    ]);
    let mut second = handshake();
    second.extend([message("Go on"), success("Going on.")]);
    let (scripted, driver) = claude(vec![Ok(first), Ok(second)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Accept the plan");
    driver.end(&session);
    send(&store, &session, "Go on");

    scripted.assert_followed();
    assert!(
        turn(&store, &session, 0).items.iter().any(|item| matches!(
            item,
            Item::Status {
                kind: StatusKind::NewConversation,
                ..
            }
        )),
        "the reply says a new conversation started"
    );
    assert_eq!(
        conversations(&scripted)[1],
        Conversation::Resume("11111111-1111-4111-8111-111111111111".into())
    );
}

/// The driver's `get_usage`, as Claude Code expects it (ADR 0043).
fn asks_for_usage() -> Step {
    Step::Expect(json!({
        "type": "control_request",
        "request": { "subtype": "get_usage", "skip_behaviors": true }
    }))
}

/// Claude Code's answer to `get_usage`.
fn usage_answer(answer: &Value) -> Step {
    Step::Answer(
        json!({ "type": "control_response", "response": { "subtype": "success", "response": answer } }),
    )
}

/// A Claude plan 42% into its 5-hour limit and 18% into its weekly one.
fn plan_usage() -> Value {
    json!({
        "session": { "total_cost_usd": 0 },
        "subscription_type": "max",
        "rate_limits_available": true,
        "rate_limits": {
            "five_hour": { "utilization": 42.4, "resets_at": "2026-10-09T15:10:00+00:00" },
            "seven_day": { "utilization": 18, "resets_at": "2026-10-13T09:00:00+00:00" },
            "seven_day_opus": { "utilization": 3, "resets_at": "2026-10-13T09:00:00+00:00" },
            "model_scoped": []
        },
        "behaviors": null
    })
}

fn window(kind: UsageWindowKind, percent: u32, resets_at: Option<&str>) -> UsageWindow {
    UsageWindow {
        kind,
        percent,
        resets_at: resets_at.map(str::to_owned),
        status: UsageStatus::Allowed,
    }
}

fn asking_claude(
    scripts: Vec<Result<Vec<Step>, LaunchError>>,
) -> (Arc<Scripted>, Arc<ClaudeDriver>) {
    let (scripted, driver) = claude(scripts);
    driver.ask_for_usage(true);
    (scripted, driver)
}

#[test]
fn a_claude_code_started_to_ask_reports_the_5_hour_and_weekly_limits_and_no_message_is_sent() {
    let mut script = handshake();
    script.extend([asks_for_usage(), usage_answer(&plan_usage())]);
    let (scripted, driver) = asking_claude(vec![Ok(script)]);
    assert_eq!(driver.usage_limits().report, UsageReport::Unknown);

    let limits = driver.refresh_usage(Path::new(FOLDER), Duration::ZERO);

    scripted.assert_followed();
    assert_eq!(limits.report, UsageReport::Reported);
    assert_eq!(
        limits.windows,
        [
            window(
                UsageWindowKind::FiveHour,
                42,
                Some("2026-10-09T15:10:00+00:00")
            ),
            window(
                UsageWindowKind::Weekly,
                18,
                Some("2026-10-13T09:00:00+00:00")
            ),
        ],
        "only the two windows, in whole percentages"
    );
    assert_eq!(driver.usage_limits(), limits, "the driver keeps them");
    let written = scripted.written.lock().expect("written");
    assert!(
        written.iter().all(|frame| frame["type"] != "user"),
        "no message was sent: {written:?}"
    );
}

#[test]
fn signed_out_claude_code_reports_no_usage_limits_for_this_sign_in() {
    let recorded: Value =
        serde_json::from_str(include_str!("fixtures/get-usage-signed-out-2.1.295.json"))
            .expect("the recorded answer");
    let mut script = handshake();
    script.extend([
        asks_for_usage(),
        usage_answer(&recorded["response"]["response"]),
    ]);
    let (scripted, driver) = asking_claude(vec![Ok(script)]);

    let limits = driver.refresh_usage(Path::new(FOLDER), Duration::ZERO);

    scripted.assert_followed();
    assert_eq!(limits.report, UsageReport::NotForThisSignIn);
    assert!(limits.windows.is_empty());
}

#[test]
fn a_claude_code_that_does_not_know_get_usage_is_reported_as_not_supported() {
    let mut script = handshake();
    script.extend([
        asks_for_usage(),
        Step::Answer(json!({
            "type": "control_response",
            "response": { "subtype": "error", "error": "Unknown control request subtype: get_usage" }
        })),
    ]);
    let (scripted, driver) = asking_claude(vec![Ok(script)]);

    let limits = driver.refresh_usage(Path::new(FOLDER), Duration::ZERO);

    scripted.assert_followed();
    assert_eq!(limits.report, UsageReport::Unsupported);
    assert!(limits.windows.is_empty());
}

#[test]
fn an_answer_of_an_unknown_shape_shows_only_what_it_can_read() {
    let mut script = handshake();
    script.extend([
        asks_for_usage(),
        usage_answer(&json!({
            "rate_limits_available": true,
            "rate_limits": {
                "five_hour": { "utilization": null, "resets_at": null },
                "seven_day": { "utilization": "lots", "resets_at": 7 },
                "something_new": { "utilization": 99 }
            }
        })),
    ]);
    let (scripted, driver) = asking_claude(vec![Ok(script)]);

    let limits = driver.refresh_usage(Path::new(FOLDER), Duration::ZERO);

    scripted.assert_followed();
    assert_eq!(limits.report, UsageReport::Reported);
    assert!(
        limits.windows.is_empty(),
        "a window with no percentage is left out: {limits:?}"
    );
}

#[test]
fn a_driver_that_is_not_to_ask_for_usage_starts_nothing() {
    let (scripted, driver) = claude(vec![Ok(handshake())]);

    let limits = driver.refresh_usage(Path::new(FOLDER), Duration::ZERO);

    assert_eq!(limits.report, UsageReport::Unknown);
    assert!(scripted.starts.lock().expect("starts").is_empty());
}

#[test]
fn without_claude_code_the_usage_limits_stay_unknown() {
    let (_scripted, driver) = asking_claude(vec![Err(LaunchError::NotInstalled)]);

    let limits = driver.refresh_usage(Path::new(FOLDER), Duration::ZERO);

    assert_eq!(limits.report, UsageReport::Unknown);
}

#[test]
fn the_app_hears_the_usage_limits_when_they_change() {
    let mut script = handshake();
    script.extend([asks_for_usage(), usage_answer(&plan_usage())]);
    let (scripted, driver) = asking_claude(vec![Ok(script)]);
    let heard = Arc::new(std::sync::Mutex::new(Vec::new()));
    let hearing = Arc::clone(&heard);
    driver.on_usage_limits(Arc::new(move |limits| {
        hearing.lock().expect("heard").push(limits.clone());
    }));

    driver.refresh_usage(Path::new(FOLDER), Duration::ZERO);

    scripted.assert_followed();
    let heard = heard.lock().expect("heard");
    assert_eq!(heard.len(), 1);
    assert_eq!(heard[0].report, UsageReport::Reported);
}

#[test]
fn usage_limits_are_not_asked_for_twice_within_a_minute() {
    let mut script = handshake();
    script.extend([asks_for_usage(), usage_answer(&plan_usage())]);
    let (scripted, driver) = asking_claude(vec![Ok(script), Ok(handshake())]);

    driver.refresh_usage(Path::new(FOLDER), Duration::ZERO);
    driver.refresh_usage(Path::new(FOLDER), Duration::ZERO);

    scripted.assert_followed();
    assert_eq!(scripted.starts.lock().expect("starts").len(), 1);
}

/// Waits until the driver's usage limits pass `test`, for answers that come in on their own.
fn until_usage(driver: &ClaudeDriver, test: impl Fn(&crate::usage::UsageLimits) -> bool) {
    until("the usage limits to change", Duration::from_secs(5), || {
        let limits = driver.usage_limits();
        if test(&limits) { Ok(()) } else { Err(limits) }
    });
}

/// Claude Code's `rate_limit_event`, as it sends one during a turn.
fn rate_limit(info: &Value) -> Step {
    Step::Play(
        json!({ "type": "rate_limit_event", "rate_limit_info": info, "uuid": "u1", "session_id": "c1" }),
    )
}

#[test]
fn when_a_claude_reply_ends_its_claude_code_is_asked_for_the_usage_limits() {
    let mut script = handshake();
    script.extend([
        message("Hello"),
        success("Hi."),
        asks_for_usage(),
        usage_answer(&plan_usage()),
    ]);
    let (scripted, driver) = asking_claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Hello");

    until_usage(&driver, |limits| limits.report == UsageReport::Reported);
    scripted.assert_followed();
    assert_eq!(
        scripted.starts.lock().expect("starts").len(),
        1,
        "the session's own Claude Code was asked"
    );
}

#[test]
fn a_rate_limit_event_updates_the_window_it_names_and_says_when_it_is_near_its_limit() {
    let mut script = handshake();
    script.extend([
        message("Hello"),
        rate_limit(&json!({
            "status": "allowed_warning", "rateLimitType": "five_hour",
            "utilization": 0.912, "resetsAt": 1_791_558_600
        })),
        success("Hi."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Hello");

    until_usage(&driver, |limits| !limits.windows.is_empty());
    scripted.assert_followed();
    let limits = driver.usage_limits();
    assert_eq!(limits.report, UsageReport::Reported);
    assert_eq!(
        limits.windows,
        [UsageWindow {
            kind: UsageWindowKind::FiveHour,
            percent: 91,
            resets_at: Some("2026-10-09T15:10:00Z".into()),
            status: UsageStatus::Warning,
        }]
    );
}

#[test]
fn a_refused_window_is_at_its_limit_and_other_windows_stay_as_they_were() {
    let mut listening = handshake();
    listening.extend([asks_for_usage(), usage_answer(&plan_usage())]);
    let mut script = handshake();
    script.extend([
        message("Hello"),
        rate_limit(&json!({ "status": "rejected", "rateLimitType": "seven_day", "resetsAt": 1_791_882_000 })),
        rate_limit(&json!({ "status": "allowed", "rateLimitType": "seven_day_opus", "utilization": 0.5 })),
        rate_limit(&json!({ "status": "allowed" })),
        success("Hi."),
    ]);
    let (scripted, driver) = asking_claude(vec![Ok(listening), Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);
    driver.refresh_usage(Path::new(FOLDER), Duration::ZERO);

    send(&store, &session, "Hello");

    until_usage(&driver, |limits| {
        limits
            .windows
            .iter()
            .any(|window| window.status == UsageStatus::Rejected)
    });
    scripted.assert_followed();
    assert_eq!(
        driver.usage_limits().windows,
        [
            window(
                UsageWindowKind::FiveHour,
                42,
                Some("2026-10-09T15:10:00+00:00")
            ),
            UsageWindow {
                kind: UsageWindowKind::Weekly,
                percent: 100,
                resets_at: Some("2026-10-13T09:00:00Z".into()),
                status: UsageStatus::Rejected,
            },
        ],
        "per-model windows and frames that name no window change nothing"
    );
}

#[test]
fn asking_again_uses_a_claude_code_that_is_running_and_has_nothing_to_do() {
    let mut newer = plan_usage();
    newer["rate_limits"]["five_hour"]["utilization"] = json!(57);
    let mut script = handshake();
    script.extend([
        message("Hello"),
        success("Hi."),
        asks_for_usage(),
        usage_answer(&plan_usage()),
        asks_for_context(),
        asks_for_usage(),
        usage_answer(&newer),
    ]);
    let (scripted, driver) = claude_with(vec![Ok(script)], |driver| {
        driver.with_usage_floor(Duration::ZERO)
    });
    driver.ask_for_usage(true);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Hello");
    until_usage(&driver, |limits| limits.report == UsageReport::Reported);

    driver.refresh_usage(Path::new(FOLDER), Duration::ZERO);

    until_usage(&driver, |limits| {
        limits.windows.first().is_some_and(|w| w.percent == 57)
    });
    scripted.assert_followed();
    assert_eq!(scripted.starts.lock().expect("starts").len(), 1);
}

#[test]
fn usage_limits_younger_than_asked_for_are_not_asked_for_again() {
    let mut script = handshake();
    script.extend([asks_for_usage(), usage_answer(&plan_usage())]);
    let (scripted, driver) = claude_with(vec![Ok(script), Ok(handshake())], |driver| {
        driver.with_usage_floor(Duration::ZERO)
    });
    driver.ask_for_usage(true);

    driver.refresh_usage(Path::new(FOLDER), Duration::ZERO);
    driver.refresh_usage(Path::new(FOLDER), Duration::from_mins(5));

    scripted.assert_followed();
    assert_eq!(scripted.starts.lock().expect("starts").len(), 1);
}

#[test]
fn a_claude_code_that_cannot_answer_get_usage_keeps_what_its_rate_limit_events_said() {
    let mut script = handshake();
    script.extend([
        message("Hello"),
        rate_limit(&json!({ "status": "allowed", "rateLimitType": "five_hour", "utilization": 0.3 })),
        success("Hi."),
        asks_for_usage(),
        Step::Answer(json!({
            "type": "control_response",
            "response": { "subtype": "error", "error": "Unknown control request subtype: get_usage" }
        })),
        rate_limit(&json!({ "status": "allowed", "rateLimitType": "seven_day", "utilization": 0.1 })),
    ]);
    let (scripted, driver) = asking_claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Hello");

    until_usage(&driver, |limits| limits.windows.len() == 2);
    scripted.assert_followed();
    let limits = driver.usage_limits();
    assert_eq!(limits.report, UsageReport::Reported);
    assert_eq!(
        limits
            .windows
            .iter()
            .map(|window| (window.kind, window.percent))
            .collect::<Vec<_>>(),
        [
            (UsageWindowKind::FiveHour, 30),
            (UsageWindowKind::Weekly, 10)
        ],
        "the error took nothing away"
    );
}

#[test]
fn a_claude_code_started_only_to_ask_for_usage_leaves_the_lists_to_the_one_that_hears_them() {
    let mut asking = handshake_listing(&listed_commands(), &listed_models());
    asking.extend([asks_for_usage(), usage_answer(&plan_usage())]);
    let listing = handshake_listing(&listed_commands(), &listed_models());
    let (scripted, driver) = asking_claude(vec![Ok(asking), Ok(listing)]);

    driver.refresh_usage(Path::new(FOLDER), Duration::ZERO);

    assert!(
        driver.catalog_in(Path::new(FOLDER)).is_empty(),
        "it left before the commands that plugins push could arrive"
    );
    driver.ensure_catalog_with(Path::new(FOLDER), Duration::from_millis(100));
    scripted.assert_followed();
    assert_eq!(scripted.starts.lock().expect("starts").len(), 2);
    assert_eq!(driver.catalog_in(Path::new(FOLDER)).models.len(), 2);
}

/// The driver's `get_context_usage`, as Claude Code expects it (ADR 0044).
fn asks_for_context() -> Step {
    Step::Expect(json!({
        "type": "control_request",
        "request": { "subtype": "get_context_usage", "detail": "summary" }
    }))
}

/// The real Claude Code 2.1.292's answer to `get_context_usage`.
fn context_answer() -> Step {
    let recorded: Value =
        serde_json::from_str(include_str!("fixtures/get-context-usage-2.1.292.json"))
            .expect("the recorded answer");
    Step::Answer(json!({
        "type": "control_response",
        "response": { "subtype": "success", "response": recorded["response"]["response"] }
    }))
}

/// A Claude driver that waits as long as a real Claude Code needs to report its context window.
fn reporting_claude(
    scripts: Vec<Result<Vec<Step>, LaunchError>>,
) -> (Arc<Scripted>, Arc<ClaudeDriver>) {
    claude_with(scripts, |driver| {
        driver.with_context_patience(Duration::from_secs(5))
    })
}

#[test]
fn when_a_claude_reply_ends_the_session_keeps_how_full_its_context_window_is() {
    let mut script = handshake();
    script.extend([
        message("Hello"),
        success("Hi."),
        asks_for_context(),
        context_answer(),
    ]);
    let (scripted, driver) = reporting_claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    let events = send(&store, &session, "Hello");

    scripted.assert_followed();
    assert_eq!(turn(&store, &session, 0).status, TurnStatus::Done);
    let kept = store
        .session(&session)
        .expect("the session")
        .context_window
        .expect("a context window");
    assert_eq!(
        (kept.used, kept.size, kept.percent, kept.compacts_at),
        (17_117, 1_000_000, 2, Some(967_000))
    );
    let finished = events
        .iter()
        .position(|event| matches!(event, TurnEvent::Finished { .. }))
        .expect("the reply finished");
    let reported = events
        .iter()
        .position(|event| matches!(event, TurnEvent::ContextWindowChanged { .. }))
        .expect("the page heard the context window");
    assert!(
        finished < reported,
        "the reply is not held up for it: {events:?}"
    );
}

#[test]
fn a_claude_code_that_cannot_report_its_context_window_leaves_the_reply_as_it_was() {
    let mut script = handshake();
    script.extend([
        message("Hello"),
        success("Hi."),
        asks_for_context(),
        Step::Answer(json!({
            "type": "control_response",
            "response": { "subtype": "error", "error": "Unknown control request subtype: get_context_usage" }
        })),
    ]);
    let (scripted, driver) = reporting_claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    let events = send(&store, &session, "Hello");

    scripted.assert_followed();
    let kept = store.session(&session).expect("the session");
    assert_eq!(kept.context_window, None);
    assert_eq!(kept.turns[0].status, TurnStatus::Done);
    assert!(
        events
            .iter()
            .all(|event| !matches!(event, TurnEvent::ContextWindowChanged { .. })),
        "{events:?}"
    );
}

/// The driver's `set_permission_mode`, as Claude Code expects it (ADR 0044).
fn sets_permission_mode(mode: &str) -> Step {
    Step::Expect(json!({
        "type": "control_request",
        "request": { "subtype": "set_permission_mode", "mode": mode }
    }))
}

/// Claude Code's report of the mode it is in, as it sends one after every change.
fn status(mode: &str) -> Step {
    Step::Play(json!({
        "type": "system", "subtype": "status", "status": null, "permissionMode": mode, "session_id": "c1"
    }))
}

/// What the store tells about sessions outside their replies' items, as what the driver said. The
/// test hears it as the app does, after the store has heard and kept it.
fn hear_changes(store: &SessionStore) -> Arc<std::sync::Mutex<Vec<(String, SessionChange)>>> {
    let heard = Arc::new(std::sync::Mutex::new(Vec::new()));
    let hearing = Arc::clone(&heard);
    store.on_events(Arc::new(move |event: SessionEvent| {
        let said = match event {
            SessionEvent::PermissionModeChanged {
                session_id,
                mode,
                refused: None,
            } => (session_id, SessionChange::PermissionMode(mode)),
            SessionEvent::PermissionModeChanged {
                session_id,
                mode,
                refused: Some(reason),
            } => (
                session_id,
                SessionChange::PermissionModeRefused { kept: mode, reason },
            ),
            SessionEvent::Named { session_id, title } => (session_id, SessionChange::Named(title)),
            _ => return,
        };
        hearing.lock().expect("heard").push(said);
    }));
    heard
}

/// Waits until the store has told `change` about `session`, and checks that it keeps it.
fn until_heard(
    store: &SessionStore,
    heard: &std::sync::Mutex<Vec<(String, SessionChange)>>,
    session: &str,
    change: &SessionChange,
) {
    until(&format!("{change:?}"), Duration::from_secs(5), || {
        let heard = heard.lock().expect("heard");
        if heard
            .iter()
            .any(|(about, said)| about == session && said == change)
        {
            Ok(())
        } else {
            Err(heard.clone())
        }
    });
    let kept = store.session(session).expect("the session");
    match change {
        SessionChange::PermissionMode(mode)
        | SessionChange::PermissionModeRefused { kept: mode, .. } => {
            assert_eq!(kept.permission_mode, *mode, "the store keeps the mode");
        }
        SessionChange::Named(title) => {
            assert_eq!(
                kept.title.as_deref(),
                Some(title.as_str()),
                "the store keeps the name"
            );
        }
        _ => {}
    }
}

#[test]
fn claude_code_starts_in_the_session_s_permission_mode() {
    let (scripted, driver) = claude(vec![Ok(answers("Hello", "Hi."))]);
    let store = store(&driver);
    let session = claude_session(&store);
    store
        .set_permission_mode(&session, PermissionMode::AcceptEdits)
        .expect("chosen");

    send(&store, &session, "Hello");

    scripted.assert_followed();
    let starts = scripted.starts.lock().expect("starts");
    assert_eq!(starts[0].permission_mode, PermissionMode::AcceptEdits);
}

#[test]
fn a_new_permission_mode_goes_to_the_running_claude_code_at_once_and_is_heard_back() {
    let mut script = answers("Hello", "Hi.");
    script.extend([
        asks_for_context(),
        sets_permission_mode("plan"),
        Step::Answer(json!({
            "type": "control_response",
            "response": { "subtype": "success", "response": { "mode": "plan" } }
        })),
        status("plan"),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let heard = hear_changes(&store);
    let session = claude_session(&store);
    send(&store, &session, "Hello");

    driver.set_permission_mode(&session, PermissionMode::Plan);

    until_heard(
        &store,
        &heard,
        &session,
        &SessionChange::PermissionMode(PermissionMode::Plan),
    );
    scripted.assert_followed();
    assert_eq!(
        scripted.starts.lock().expect("starts").len(),
        1,
        "no new Claude Code"
    );
}

#[test]
fn a_permission_mode_claude_code_refuses_leaves_the_one_it_is_in() {
    let mut script = answers("Hello", "Hi.");
    script.extend([
        asks_for_context(),
        sets_permission_mode("auto"),
        Step::Answer(json!({
            "type": "control_response",
            "response": { "subtype": "error", "error": "Auto mode is not available for this account" }
        })),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let heard = hear_changes(&store);
    let session = claude_session(&store);
    send(&store, &session, "Hello");

    driver.set_permission_mode(&session, PermissionMode::Auto);

    until_heard(
        &store,
        &heard,
        &session,
        &SessionChange::PermissionModeRefused {
            kept: PermissionMode::Manual,
            reason: "Auto mode is not available for this account".into(),
        },
    );
    scripted.assert_followed();
}

#[test]
fn a_permission_mode_claude_code_takes_itself_during_a_reply_is_heard() {
    let mut script = handshake();
    script.extend([message("Plan it"), status("plan"), success("Planned.")]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let heard = hear_changes(&store);
    let session = claude_session(&store);

    send(&store, &session, "Plan it");

    until_heard(
        &store,
        &heard,
        &session,
        &SessionChange::PermissionMode(PermissionMode::Plan),
    );
    scripted.assert_followed();
}

#[test]
fn the_mode_claude_code_says_it_started_in_is_followed_when_it_is_not_the_one_asked_for() {
    let mut script = vec![
        Step::Expect(json!({ "type": "control_request", "request": { "subtype": "initialize" } })),
        Step::Answer(json!({
            "type": "control_response",
            "response": { "subtype": "success", "response": { "commands": [], "current_permission_mode": "default" } }
        })),
    ];
    script.extend([message("Hello"), success("Hi.")]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let heard = hear_changes(&store);
    let session = claude_session(&store);
    store
        .set_permission_mode(&session, PermissionMode::Auto)
        .expect("chosen");

    send(&store, &session, "Hello");

    until_heard(
        &store,
        &heard,
        &session,
        &SessionChange::PermissionMode(PermissionMode::Manual),
    );
    scripted.assert_followed();
}

#[test]
fn bypass_permissions_starts_claude_code_again_with_the_flag_when_it_was_started_without() {
    let mut first = answers("First", "One.");
    first.push(asks_for_context());
    let mut second = handshake();
    second.extend([message("Second"), success("Two.")]);
    let (scripted, driver) = claude(vec![Ok(first), Ok(second)]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "First");
    store.allow_bypass_permissions(true);
    // Claude Code refuses the switch without the flag, so it is not asked (ADR 0044).
    store
        .set_permission_mode(&session, PermissionMode::BypassPermissions)
        .expect("allowed");
    send(&store, &session, "Second");

    scripted.assert_followed();
    let starts = scripted.starts.lock().expect("starts");
    assert_eq!(starts.len(), 2);
    assert!(!starts[0].allow_bypass);
    assert!(starts[1].allow_bypass);
    assert_eq!(starts[1].permission_mode, PermissionMode::BypassPermissions);
    assert!(matches!(starts[1].conversation, Conversation::Resume(_)));
    assert!(
        scripted
            .written
            .lock()
            .expect("written")
            .iter()
            .all(|frame| frame["request"]["subtype"] != "set_permission_mode"),
    );
}

#[test]
fn going_back_to_the_mode_claude_code_applies_while_another_is_asked_is_sent_too() {
    let mut script = answers("Hello", "Hi.");
    script.extend([
        asks_for_context(),
        sets_permission_mode("plan"),
        sets_permission_mode("default"),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Hello");

    driver.set_permission_mode(&session, PermissionMode::Plan);
    driver.set_permission_mode(&session, PermissionMode::Manual);

    until(
        "the second mode to be asked",
        Duration::from_secs(5),
        || {
            let asked = scripted
                .written
                .lock()
                .expect("written")
                .iter()
                .filter(|frame| frame["request"]["subtype"] == "set_permission_mode")
                .count();
            if asked >= 2 { Ok(()) } else { Err(asked) }
        },
    );
    scripted.assert_followed();
}

#[test]
fn a_reply_brings_a_running_claude_code_to_the_session_s_permission_mode_first() {
    let mut script = answers("First", "One.");
    script.extend([
        asks_for_context(),
        sets_permission_mode("acceptEdits"),
        message("Second"),
        success("Two."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "First");
    // Changed where the driver did not hear it, as when nothing was running to tell.
    store
        .set_permission_mode(&session, PermissionMode::AcceptEdits)
        .expect("chosen");

    send(&store, &session, "Second");

    scripted.assert_followed();
    assert_eq!(scripted.starts.lock().expect("starts").len(), 1);
}

/// The plan Claude asks to start, in `ExitPlanMode`'s input (ADR 0044).
const PLAN: &str = "1. Read the build script\n2. Fix the path";

/// Claude, in Plan mode, asks to start a plan with `ExitPlanMode`: the start of a script.
fn asks_to_start_a_plan(input: &Value) -> Vec<Step> {
    let mut script = handshake();
    script.extend([
        message("Plan the fix"),
        assistant(
            "msg_1",
            &json!([{ "type": "tool_use", "id": "toolu_p", "name": "ExitPlanMode", "input": input }]),
        ),
        Step::Play(json!({
            "type": "control_request",
            "request_id": "r1",
            "request": { "subtype": "can_use_tool", "tool_name": "ExitPlanMode", "input": input, "tool_use_id": "toolu_p" }
        })),
    ]);
    script
}

/// Waits until the session's first turn shows a plan that waits, and answers its id.
fn until_plan(store: &SessionStore, session: &str) -> String {
    until_some("a plan that waits", Duration::from_secs(10), || {
        store
            .session(session)
            .expect("the session")
            .turns
            .first()
            .and_then(|first| {
                first.items.iter().find_map(|item| match item {
                    Item::Plan {
                        id,
                        state: PlanState::Waiting,
                        ..
                    } => Some(id.clone()),
                    _ => None,
                })
            })
    })
}

/// The plan item of a turn.
fn plan_of(turn: &Turn) -> Item {
    turn.items
        .iter()
        .find(|item| matches!(item, Item::Plan { .. }))
        .cloned()
        .expect("the plan")
}

#[test]
fn a_plan_started_accepting_edits_is_allowed_with_the_mode_and_the_session_follows_it() {
    let input = json!({ "plan": PLAN });
    let mut script = asks_to_start_a_plan(&input);
    script.extend([
        Step::Expect(json!({
            "type": "control_response",
            "response": {
                "subtype": "success",
                "request_id": "r1",
                "response": {
                    "behavior": "allow",
                    "updatedInput": input,
                    "updatedPermissions": [{ "type": "setMode", "mode": "acceptEdits", "destination": "session" }]
                }
            }
        })),
        tool_result("toolu_p", "The plan was approved.", false),
        success("Fixed."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = Arc::new(store(&driver));
    let heard = hear_changes(&store);
    let session = claude_session(&store);
    store
        .set_permission_mode(&session, PermissionMode::Plan)
        .expect("planning");
    let replying = {
        let (store, session) = (Arc::clone(&store), session.clone());
        std::thread::spawn(move || send(&store, &session, "Plan the fix"))
    };

    let waiting = until_plan(&store, &session);
    store
        .answer_plan(&session, &waiting, PlanAnswer::StartAcceptingEdits, None)
        .expect("answered");
    joined("the reply to end", replying, Duration::from_secs(10));

    scripted.assert_followed();
    until_heard(
        &store,
        &heard,
        &session,
        &SessionChange::PermissionMode(PermissionMode::AcceptEdits),
    );
    let turn = turn(&store, &session, 0);
    assert_eq!(turn.status, TurnStatus::Done);
    assert_eq!(
        plan_of(&turn),
        Item::Plan {
            id: format!("{}-plan-r1", turn.id),
            tool_call_id: Some(format!("{}-toolu_p", turn.id)),
            plan: Some(PLAN.into()),
            feedback: None,
            state: PlanState::StartedAcceptingEdits,
        }
    );
    assert!(
        !turn
            .items
            .iter()
            .any(|item| matches!(item, Item::ToolCall { .. })),
        "the card shows the plan, not its tool call: {:#?}",
        turn.items
    );
}

#[test]
fn keep_planning_denies_with_the_person_s_words_and_the_reply_goes_on() {
    let mut script = asks_to_start_a_plan(&json!({ "plan": PLAN }));
    script.extend([
        Step::Expect(json!({
            "type": "control_response",
            "response": {
                "subtype": "success",
                "request_id": "r1",
                "response": {
                    "behavior": "deny",
                    "message": "The person wants to keep planning. What should change: Test it first.",
                    "interrupt": false
                }
            }
        })),
        tool_result("toolu_p", "The person wants to keep planning.", true),
        success("I will add a test step."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);
    let replying = {
        let (store, session) = (Arc::clone(&store), session.clone());
        std::thread::spawn(move || send(&store, &session, "Plan the fix"))
    };

    let waiting = until_plan(&store, &session);
    store
        .answer_plan(
            &session,
            &waiting,
            PlanAnswer::KeepPlanning,
            Some("  Test it first.  ".into()),
        )
        .expect("answered");
    joined("the reply to end", replying, Duration::from_secs(10));

    scripted.assert_followed();
    let turn = turn(&store, &session, 0);
    assert_eq!(turn.status, TurnStatus::Done);
    assert!(matches!(
        plan_of(&turn),
        Item::Plan { state: PlanState::KeptPlanning, feedback: Some(feedback), .. } if feedback == "Test it first."
    ));
}

#[test]
fn a_plan_without_its_text_still_waits_and_stopping_denies_it() {
    let mut script = asks_to_start_a_plan(&json!({}));
    script.extend([
        Step::Expect(json!({
            "type": "control_response",
            "response": { "subtype": "success", "request_id": "r1", "response": { "behavior": "deny" } }
        })),
        Step::Expect(json!({ "type": "control_request", "request": { "subtype": "interrupt" } })),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);
    let replying = {
        let (store, session) = (Arc::clone(&store), session.clone());
        std::thread::spawn(move || send(&store, &session, "Plan the fix"))
    };

    let waiting = until_plan(&store, &session);
    assert!(matches!(
        plan_of(&turn(&store, &session, 0)),
        Item::Plan { plan: None, .. }
    ));
    store.stop_turn(&session).expect("stopped");
    joined("the reply to end", replying, Duration::from_secs(10));

    scripted.assert_followed();
    let stopped = turn(&store, &session, 0);
    assert!(matches!(
        plan_of(&stopped),
        Item::Plan {
            state: PlanState::Cancelled,
            ..
        }
    ));
    assert_eq!(
        store.answer_plan(&session, &waiting, PlanAnswer::StartAskingFirst, None),
        Err(StoreError::NotWaiting),
        "a plan that no longer waits takes no answer"
    );
}

/// The driver's `generate_session_title`, as Claude Code expects it (ADR 0050).
fn title_request(description: &str) -> Step {
    Step::Expect(json!({
        "type": "control_request",
        "request": { "subtype": "generate_session_title", "description": description, "persist": false }
    }))
}

#[test]
fn claude_code_names_a_session_from_its_first_message() {
    let prompt = "Why does my login test time out on CI but pass on my laptop?";
    named_from(prompt, prompt);
}

#[test]
fn a_first_slash_command_asks_for_a_name_from_its_arguments() {
    named_from(
        "/team:inspect   Login test timeout in CI",
        "Login test timeout in CI",
    );
}

fn named_from(prompt: &str, description: &str) {
    let mut script = handshake();
    script.extend([
        message(prompt),
        // Claude Code can ask a question before accepting the message. A request
        // for its name before the replay would have no message to work from.
        Step::Play(json!({"type":"control_request","request_id":"early","request":{"subtype":"unknown"}})),
        Step::Expect(json!({"type":"control_response","response":{"request_id":"early"}})),
        replayed(prompt,"first"),
        title_request(description),
        // The real Claude Code 2.1.292's answer.
        Step::Answer(json!({
            "type": "control_response",
            "response": { "subtype": "success", "response": { "title": "Login test timeout in CI" } }
        })),
        success("It is the clock."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let heard = hear_changes(&store);
    let session = claude_session(&store);

    send(&store, &session, prompt);

    until_heard(
        &store,
        &heard,
        &session,
        &SessionChange::Named("Login test timeout in CI".to_owned()),
    );
    scripted.assert_followed();
}

#[test]
fn only_the_first_message_asks_claude_code_for_a_name() {
    let mut script = handshake();
    script.extend([message("First"), success("One."), title_request("First")]);
    script.push(Step::Answer(json!({
        "type": "control_response",
        "response": { "subtype": "success", "response": { "title": "A name" } }
    })));
    script.extend([asks_for_context(), message("Second"), success("Two.")]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "First");
    send(&store, &session, "Second");

    scripted.assert_followed();
    let asked = scripted
        .written
        .lock()
        .expect("written")
        .iter()
        .filter(|frame| frame["request"]["subtype"] == "generate_session_title")
        .count();
    assert_eq!(asked, 1);
}

#[test]
fn a_claude_code_that_cannot_name_a_session_changes_nothing() {
    let mut script = handshake();
    script.extend([
        message("First"),
        replayed("First","first"),
        title_request("First"),
        Step::Answer(json!({
            "type": "control_response",
            "response": { "subtype": "error", "error": "Unknown control request subtype: generate_session_title" }
        })),
        // Claude Code's frames are taken in the order they come: once this one is heard, the
        // refusal before it has been dealt with.
        status("plan"),
        success("One."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let heard = hear_changes(&store);
    let session = claude_session(&store);

    send(&store, &session, "First");

    until_heard(
        &store,
        &heard,
        &session,
        &SessionChange::PermissionMode(PermissionMode::Plan),
    );
    scripted.assert_followed();
    assert_eq!(
        *heard.lock().expect("heard"),
        vec![(
            session.clone(),
            SessionChange::PermissionMode(PermissionMode::Plan)
        )],
        "no name was told"
    );
    assert_eq!(
        store
            .session(&session)
            .expect("the session")
            .title
            .as_deref(),
        Some("First")
    );
}

/// The driver's `reload_plugins`, asking Claude Code to hold a reload that would cost the prompt
/// cache (ADR 0053).
fn asks_to_reload() -> Step {
    Step::Expect(json!({
        "type": "control_request",
        "request": { "subtype": "reload_plugins", "hold_on_cache_impact": true }
    }))
}

/// A session's Claude Code that answers one message, then `reload_plugins` with `answer`.
fn reloading(answer: &Value) -> Vec<Step> {
    let mut script = handshake_listing(&listed_commands(), &listed_models());
    script.extend([
        message("Hello"),
        success("Hi."),
        asks_for_context(),
        context_answer(),
        asks_to_reload(),
        Step::Answer(json!({
            "type": "control_response",
            "response": { "subtype": "success", "response": answer }
        })),
    ]);
    script
}

fn command_names(driver: &ClaudeDriver) -> Vec<String> {
    driver
        .catalog_in(Path::new(FOLDER))
        .commands
        .into_iter()
        .map(|command| command.name)
        .collect()
}

#[test]
fn a_running_claude_code_reloads_its_plugins_and_its_commands_replace_the_list() {
    let (scripted, driver) = claude(vec![Ok(reloading(&json!({
        "held": false,
        "commands": [
            { "name": "compact", "description": "", "argumentHint": "", "builtin": true },
            { "name": "github:review", "description": "Reviews", "argumentHint": "" }
        ],
        "error_count": 0
    })))]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Hello");

    let reloaded = driver.reload_plugins(Path::new(FOLDER));

    scripted.assert_followed();
    assert!(!reloaded.waiting);
    assert_eq!(command_names(&driver), ["compact", "github:review"]);
    assert_eq!(
        scripted.starts.lock().expect("starts").len(),
        1,
        "no Claude Code was started"
    );
}

#[test]
fn a_reload_held_for_the_prompt_cache_leaves_the_commands_and_says_the_session_waits() {
    let (scripted, driver) = claude(vec![Ok(reloading(&json!({
        "held": true,
        "cache_impact": { "tools_changed": true }
    })))]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Hello");

    let reloaded = driver.reload_plugins(Path::new(FOLDER));

    scripted.assert_followed();
    assert!(reloaded.waiting);
    assert_eq!(command_names(&driver), ["compact", "mattpocock-skills:tdd"]);
}

#[test]
fn every_running_claude_code_is_asked_to_reload() {
    let applied = json!({ "held": false, "commands": [{ "name": "compact", "description": "", "argumentHint": "" }] });
    let held = json!({ "held": true });
    let (scripted, driver) = claude(vec![Ok(reloading(&applied)), Ok(reloading(&held))]);
    let store = store(&driver);
    let first = claude_session(&store);
    let second = claude_session(&store);
    send(&store, &first, "Hello");
    send(&store, &second, "Hello");

    let reloaded = driver.reload_plugins(Path::new(FOLDER));

    scripted.assert_followed();
    assert!(reloaded.waiting, "one of them held its reload");
    let written = scripted.written.lock().expect("written");
    let reloads = written
        .iter()
        .filter(|frame| frame["request"]["subtype"] == "reload_plugins")
        .count();
    assert_eq!(reloads, 2);
}

#[test]
fn with_no_claude_code_running_the_lists_are_heard_again_from_one_started_for_it() {
    let fresh = json!([{ "name": "github:review", "description": "", "argumentHint": "" }]);
    let (scripted, driver) = claude(vec![Ok(handshake_listing(&fresh, &listed_models()))]);

    let reloaded = driver.reload_plugins_with(Path::new(FOLDER), Duration::from_millis(100));

    scripted.assert_followed();
    assert!(!reloaded.waiting);
    assert_eq!(command_names(&driver), ["github:review"]);
    let starts = scripted.starts.lock().expect("starts");
    assert_eq!(starts[0].conversation, Conversation::Listing);
    let written = scripted.written.lock().expect("written");
    assert!(written.iter().all(|frame| frame["type"] != "user"));
}

/// The real Claude Code 2.1.334's answer to `get_context_usage`, which names the memory files and
/// skills it loaded (ADR 0079).
fn loaded_answer() -> Step {
    let recorded: Value =
        serde_json::from_str(include_str!("fixtures/get-context-usage-2.1.334.json"))
            .expect("the recorded answer");
    Step::Answer(json!({
        "type": "control_response",
        "response": { "subtype": "success", "response": recorded["response"]["response"] }
    }))
}

fn memory_paths(loaded: &super::context::Loaded) -> Vec<&str> {
    loaded
        .memory_files
        .iter()
        .flatten()
        .map(|file| file.path.as_str())
        .collect()
}

#[test]
fn a_running_claude_code_of_the_folder_is_asked_what_it_loaded() {
    let mut script = handshake_listing(&listed_commands(), &listed_models());
    script.extend([
        message("Hello"),
        success("Hi."),
        asks_for_context(),
        context_answer(),
        asks_for_context(),
        loaded_answer(),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Hello");

    let loaded = driver.loaded(Path::new(FOLDER)).expect("what it loaded");

    scripted.assert_followed();
    assert_eq!(memory_paths(&loaded).len(), 5);
    assert_eq!(loaded.skills.map(|skills| skills.total), Some(15));
    assert_eq!(
        scripted.starts.lock().expect("starts").len(),
        1,
        "no Claude Code was started"
    );
}

#[test]
fn with_none_running_in_the_folder_one_is_started_with_no_message_asked_and_ended() {
    let mut script = handshake();
    script.extend([asks_for_context(), loaded_answer(), Step::LetGo]);
    let (scripted, driver) = claude(vec![Ok(script)]);

    let loaded = driver
        .loaded(Path::new(r"C:\Work\billing"))
        .expect("what it loaded");

    scripted.assert_followed();
    assert_eq!(
        memory_paths(&loaded)[0],
        r"C:\Users\Public\arden-probe\config\CLAUDE.md"
    );
    let starts = scripted.starts.lock().expect("starts");
    assert_eq!(starts.len(), 1);
    assert_eq!(starts[0].conversation, Conversation::Listing);
    assert_eq!(starts[0].folder, Path::new(r"C:\Work\billing"));
    let written = scripted.written.lock().expect("written");
    assert!(written.iter().all(|frame| frame["type"] != "user"));
}

#[test]
fn a_claude_code_running_in_another_folder_is_not_asked() {
    let mut running = handshake_listing(&listed_commands(), &listed_models());
    running.extend([
        message("Hello"),
        success("Hi."),
        asks_for_context(),
        context_answer(),
    ]);
    let mut started = handshake();
    started.extend([asks_for_context(), loaded_answer()]);
    let (scripted, driver) = claude(vec![Ok(running), Ok(started)]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Hello");

    let loaded = driver.loaded(Path::new(r"C:\Work\billing"));

    scripted.assert_followed();
    assert!(loaded.is_some());
    let starts = scripted.starts.lock().expect("starts");
    assert_eq!(starts.len(), 2);
    assert_eq!(starts[1].folder, Path::new(r"C:\Work\billing"));
}

#[test]
fn nothing_is_loaded_when_claude_code_cannot_start_or_answer() {
    let (_, driver) = claude(vec![Err(LaunchError::NotInstalled)]);
    assert_eq!(driver.loaded(Path::new(FOLDER)), None);

    let mut refusing = handshake();
    refusing.extend([
        asks_for_context(),
        Step::Answer(json!({
            "type": "control_response",
            "response": { "subtype": "error", "error": "Unknown subtype: get_context_usage" }
        })),
    ]);
    let (scripted, driver) = claude(vec![Ok(refusing)]);
    assert_eq!(driver.loaded(Path::new(FOLDER)), None);
    scripted.assert_followed();
}

/// The person's message, as Claude Code sends it back with its id (ADR 0071).
fn replayed(text: &str, id: &str) -> Step {
    Step::Play(json!({
        "type": "user",
        "message": { "role": "user", "content": text },
        "parent_tool_use_id": null,
        "session_id": "c1",
        "uuid": id,
        "isReplay": true
    }))
}

/// An assistant entry, with its id in the agent conversation.
fn entry(message_id: &str, content: &Value, id: &str) -> Step {
    Step::Play(json!({
        "type": "assistant",
        "message": { "id": message_id, "role": "assistant", "content": content },
        "parent_tool_use_id": null,
        "session_id": "c1",
        "uuid": id
    }))
}

fn rewind_ids(message: &str, last_entry: &str) -> RewindIds {
    RewindIds {
        message: Some(message.into()),
        last_entry: Some(last_entry.into()),
    }
}

#[test]
fn each_turn_keeps_its_message_s_id_and_its_last_assistant_entry_s_not_a_subagent_s_or_the_result_s()
 {
    let mut script = handshake();
    script.extend([
        message("Look around"),
        replayed("Look around", "user-a"),
        entry("msg_1", &json!([{ "type": "tool_use", "id": "toolu_1", "name": "Task", "input": { "description": "Look" } }]), "entry-a1"),
        Step::Play(json!({
            "type": "assistant",
            "message": { "id": "msg_s", "role": "assistant", "content": [{ "type": "text", "text": "Looking." }] },
            "parent_tool_use_id": "toolu_1",
            "session_id": "c1",
            "uuid": "subagent-entry"
        })),
        tool_result("toolu_1", "Nothing there.", false),
        entry("msg_2", &json!([{ "type": "text", "text": "Nothing there." }]), "entry-a2"),
        Step::Play(json!({ "type": "result", "subtype": "success", "is_error": false, "result": "Nothing there.", "session_id": "c1", "uuid": "result-a" })),
        asks_for_context(),
        message("Again"),
        replayed("Again", "user-b"),
        entry("msg_3", &json!([{ "type": "text", "text": "Still nothing." }]), "entry-b1"),
        success("Still nothing."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    let events = send(&store, &session, "Look around");
    send(&store, &session, "Again");

    scripted.assert_followed();
    let first = turn(&store, &session, 0);
    assert_eq!(first.rewind, rewind_ids("user-a", "entry-a2"));
    assert!(first.can_rewind());
    assert_eq!(
        turn(&store, &session, 1).rewind,
        rewind_ids("user-b", "entry-b1")
    );
    assert!(
        events
            .iter()
            .any(|event| matches!(event, TurnEvent::Rewindable { .. })),
        "the page hears that the turn can be rewound to: {events:#?}"
    );
    let sent = serde_json::to_string(&events).expect("JSON");
    assert!(
        !sent.contains("user-a") && !sent.contains("entry-a"),
        "the ids stay in Rust: {sent}"
    );
}

#[test]
fn a_stopped_reply_keeps_the_last_assistant_entry_it_saw() {
    let mut script = handshake();
    script.extend([
        message("Write a lot"),
        replayed("Write a lot", "user-a"),
        entry("msg_1", &json!([{ "type": "text", "text": "Once upon" }]), "entry-a1"),
        Step::Expect(json!({ "type": "control_request", "request": { "subtype": "interrupt" } })),
        Step::Answer(json!({ "type": "control_response", "response": { "subtype": "success", "response": { "still_queued": [] } } })),
        entry("msg_2", &json!([{ "type": "text", "text": "a time" }]), "entry-a2"),
        Step::Play(json!({ "type": "result", "subtype": "error_during_execution", "is_error": true, "result": "" })),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);
    let replying = {
        let (store, session) = (Arc::clone(&store), session.clone());
        std::thread::spawn(move || send(&store, &session, "Write a lot"))
    };
    until_text(&store, &session);

    store.stop_turn(&session).expect("stopped");
    joined("the reply to end", replying, Duration::from_secs(10));

    let stopped = turn(&store, &session, 0);
    assert_eq!(stopped.status, TurnStatus::Stopped);
    assert_eq!(stopped.rewind, rewind_ids("user-a", "entry-a1"));
    drop(store);
    scripted.assert_followed();
}

#[test]
fn a_turn_whose_message_claude_code_did_not_send_back_cannot_be_rewound_to() {
    let mut script = handshake();
    script.extend([
        message("Hello"),
        entry(
            "msg_1",
            &json!([{ "type": "text", "text": "Hi." }]),
            "entry-a1",
        ),
        success("Hi."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    let events = send(&store, &session, "Hello");

    scripted.assert_followed();
    let turn = turn(&store, &session, 0);
    assert_eq!(turn.status, TurnStatus::Done);
    assert!(!turn.can_rewind());
    assert!(
        !events
            .iter()
            .any(|event| matches!(event, TurnEvent::Rewindable { .. }))
    );
}

#[test]
fn a_dry_run_asks_the_running_claude_code_by_the_message_s_id_and_one_that_ends_cannot_rewind() {
    let mut script = handshake();
    script.extend([
        message("Hello"),
        replayed("Hello", "user-a"),
        entry(
            "msg_1",
            &json!([{ "type": "text", "text": "Hi." }]),
            "entry-a1",
        ),
        success("Hi."),
        asks_for_context(),
        Step::Expect(json!({
            "type": "control_request",
            "request": { "subtype": "rewind_files", "user_message_id": "user-a", "dry_run": true }
        })),
        Step::End,
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Hello");
    let turn_id = turn(&store, &session, 0).id;

    let preview = store.preview_rewind(&session, &turn_id).expect("a preview");

    scripted.assert_followed();
    assert!(
        matches!(
            preview.files,
            crate::rewind::FilesRewind::NotRewindable {
                refusal: crate::rewind::FilesRefusal::Unreachable {
                    code: ErrorCode::ClaudeStopped,
                    ..
                }
            }
        ),
        "{preview:#?}"
    );
    assert_eq!(scripted.starts.lock().expect("starts").len(), 1);
}

/// A Claude Code that answered "Hello", then is asked about rewinding the files since it, with
/// `dry_run`, and says nothing more.
fn asked_to_rewind_and_silent(dry_run: bool) -> Vec<Step> {
    let mut script = handshake();
    script.extend([
        message("Hello"),
        replayed("Hello", "user-a"),
        entry(
            "msg_1",
            &json!([{ "type": "text", "text": "Hi." }]),
            "entry-a1",
        ),
        success("Hi."),
        asks_for_context(),
    ]);
    let mut request = json!({ "subtype": "rewind_files", "user_message_id": "user-a" });
    if dry_run {
        request["dry_run"] = json!(true);
    }
    script.push(Step::Expect(
        json!({ "type": "control_request", "request": request }),
    ));
    script
}

#[test]
fn a_session_takes_no_message_while_its_claude_code_works_out_a_rewind() {
    let (scripted, driver) = claude_with(vec![Ok(asked_to_rewind_and_silent(true))], |driver| {
        driver.with_rewind_patience(Duration::from_millis(800))
    });
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);
    send(&store, &session, "Hello");
    let turn_id = turn(&store, &session, 0).id;

    let previewing = {
        let (store, session) = (Arc::clone(&store), session.clone());
        std::thread::spawn(move || store.preview_rewind(&session, &turn_id))
    };
    scripted.assert_followed();
    let refused = store.start_turn(&session, "Again");
    let preview = previewing.join().expect("the preview").expect("a preview");

    assert!(
        matches!(refused, Err(StoreError::TurnRunning)),
        "{refused:?}"
    );
    assert!(
        matches!(
            preview.files,
            crate::rewind::FilesRewind::NotRewindable {
                refusal: crate::rewind::FilesRefusal::Unreachable { .. }
            }
        ),
        "{preview:#?}"
    );
    assert!(
        store.start_turn(&session, "Again").is_ok(),
        "taken after it"
    );
}

#[test]
fn a_rewind_of_the_files_unanswered_in_time_ends_claude_code_and_says_it_may_have_happened() {
    let mut again = handshake();
    again.extend([Step::Expect(json!({
        "type": "control_request",
        "request": { "subtype": "rewind_files", "user_message_id": "user-a", "dry_run": true }
    }))]);
    let (scripted, driver) = claude_with(
        vec![Ok(asked_to_rewind_and_silent(false)), Ok(again)],
        |driver| driver.with_rewind_patience(Duration::from_millis(300)),
    );
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Hello");
    let turn_id = turn(&store, &session, 0).id;

    let rewound = store.rewind(&session, &turn_id, crate::rewind::RewindScope::FilesOnly);
    // The Claude Code that did not answer is gone: what comes next is asked of another.
    let _ = store.preview_rewind(&session, &turn_id);

    assert!(
        matches!(rewound, Err(StoreError::FilesRewindUnsettled)),
        "{rewound:?}"
    );
    scripted.assert_followed();
    assert_eq!(scripted.starts.lock().expect("starts").len(), 2);
    assert_eq!(store.session(&session).expect("the session").turns.len(), 1);
}

#[test]
fn after_a_rewind_the_next_claude_code_resumes_the_conversation_at_the_kept_turn_s_last_entry() {
    let mut script = handshake();
    script.extend([
        message("Hello"),
        replayed("Hello", "user-a"),
        entry(
            "msg_1",
            &json!([{ "type": "text", "text": "Hi." }]),
            "entry-a1",
        ),
        success("Hi."),
        asks_for_context(),
        message("Again"),
        replayed("Again", "user-b"),
        entry(
            "msg_2",
            &json!([{ "type": "text", "text": "Hi again." }]),
            "entry-b1",
        ),
        success("Hi again."),
        asks_for_context(),
    ]);
    let mut resumed = handshake();
    resumed.extend([
        message("Once more"),
        replayed("Once more", "user-c"),
        entry(
            "msg_3",
            &json!([{ "type": "text", "text": "Once more." }]),
            "entry-c1",
        ),
        success("Once more."),
        asks_for_context(),
    ]);
    let (scripted, driver) = claude(vec![Ok(script), Ok(resumed)]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Hello");
    send(&store, &session, "Again");
    let second = turn(&store, &session, 1).id;

    store
        .rewind(&session, &second, crate::rewind::RewindScope::TurnsOnly)
        .expect("rewound");
    send(&store, &session, "Once more");

    scripted.assert_followed();
    let starts = scripted.starts.lock().expect("starts");
    let Conversation::New(id) = &starts[0].conversation else {
        panic!("a new conversation first: {:?}", starts[0].conversation);
    };
    assert_eq!(
        starts[1].conversation,
        Conversation::ResumeAt {
            id: id.clone(),
            entry: "entry-a1".into()
        }
    );
    assert_eq!(turn(&store, &session, 1).prompt, "Once more");
}

#[test]
fn a_copy_s_first_claude_code_copies_the_original_conversation_then_carries_on_in_the_copy() {
    let answers = |prompt: &str, entry_id: &str| {
        let mut script = handshake();
        script.extend([
            message(prompt),
            replayed(prompt, &format!("user-{entry_id}")),
            entry(
                "msg_1",
                &json!([{ "type": "text", "text": "Done." }]),
                entry_id,
            ),
            success("Done."),
            asks_for_context(),
        ]);
        script
    };
    let (scripted, driver) = claude(vec![
        Ok(answers("Fix the build", "entry-a1")),
        Ok(answers("Try tabs", "entry-b1")),
        Ok(answers("And spaces", "entry-c1")),
    ]);
    let store = store(&driver);
    let original = claude_session(&store);
    send(&store, &original, "Fix the build");
    let copy = store.copy_session(&original, None).expect("a copy").id;

    send(&store, &copy, "Try tabs");
    store.restart_agent(&copy).expect("ended");
    send(&store, &copy, "And spaces");

    scripted.assert_followed();
    let starts = scripted.starts.lock().expect("starts");
    let Conversation::New(first) = &starts[0].conversation else {
        panic!("a new conversation first: {:?}", starts[0].conversation);
    };
    let Conversation::Copy { from, entry, id } = &starts[1].conversation else {
        panic!("a copy next: {:?}", starts[1].conversation);
    };
    assert_eq!(from, first);
    assert_eq!(entry.as_deref(), Some("entry-a1"));
    assert_ne!(id, first);
    assert_eq!(
        starts[2].conversation,
        Conversation::Resume(id.clone()),
        "the copy carries on in its own conversation"
    );
}

/// What a side question's Claude Code is sent first: `initialize`, with a hook that denies every
/// tool (ADR 0075).
fn side_handshake() -> Vec<Step> {
    vec![
        Step::Expect(json!({
            "type": "control_request",
            "request": {
                "subtype": "initialize",
                "hooks": { "PreToolUse": [{ "matcher": null, "hookCallbackIds": ["arden-no-tools"] }] }
            }
        })),
        Step::Answer(json!({ "type": "control_response", "response": { "subtype": "success" } })),
    ]
}

/// The line ahead of every side question (ADR 0075).
const SIDE_LINE: &str =
    "This is a side question; answer only from the conversation so far, without tools.";

/// A piece of text Claude streams, in the first block of its message.
fn text_delta(text: &str) -> Step {
    stream(
        &json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": text } }),
    )
}

/// Asks a side question as the app does, and answers what the overlay was sent.
fn ask(
    store: &SessionStore,
    session: &str,
    question: &str,
    earlier: &[AnsweredSideQuestion],
) -> Result<Vec<SideAnswerEvent>, StoreError> {
    let mut events = Vec::new();
    store.ask_side_question(session, question, earlier, |event| {
        events.push(event.clone());
        true
    })?;
    Ok(events)
}

#[test]
fn a_side_question_forks_the_conversation_blocks_every_tool_and_streams_its_answer() {
    let mut side = side_handshake();
    side.extend([
        message(&format!("{SIDE_LINE}\n\nWhich word did I give you?")),
        stream(&json!({ "type": "message_start", "message": { "id": "msg_s" } })),
        stream(&json!({ "type": "content_block_start", "index": 0, "content_block": { "type": "text", "text": "" } })),
        text_delta("PINE"),
        text_delta("APPLE"),
        assistant("msg_s", &json!([{ "type": "text", "text": "PINEAPPLE" }])),
        success("PINEAPPLE"),
    ]);
    let (scripted, driver) = claude(vec![Ok(answers("Remember PINEAPPLE", "OK.")), Ok(side)]);
    let store = store(&driver);
    let session = claude_session(&store);
    store
        .set_model(&session, Some(Model::new("opus")))
        .expect("chosen");
    send(&store, &session, "Remember PINEAPPLE");

    let events = ask(&store, &session, "Which word did I give you?", &[]).expect("asked");

    scripted.assert_followed();
    assert_eq!(
        events,
        [
            SideAnswerEvent::Text {
                text: "PINE".into()
            },
            SideAnswerEvent::Text {
                text: "APPLE".into()
            },
            SideAnswerEvent::Finished,
        ]
    );
    let starts = scripted.starts.lock().expect("starts");
    let Conversation::New(first) = &starts[0].conversation else {
        panic!("a new conversation first: {:?}", starts[0].conversation);
    };
    assert_eq!(
        starts[1].conversation,
        Conversation::Fork {
            id: first.clone(),
            entry: None
        }
    );
    assert_eq!(
        starts[1].model,
        Some(Model::new("opus")),
        "the session's model, for its cache"
    );
    assert_eq!(
        store.session(&session).expect("the session").turns.len(),
        1,
        "the session gains no turn"
    );
}

#[test]
fn a_side_question_needs_a_claude_session_that_claude_has_answered() {
    let (scripted, driver) = claude(vec![]);
    let store = store(&driver);
    let fresh = claude_session(&store);
    let demo = store
        .create_session(playground::PLAYGROUND_ID, AgentKind::Demo.into())
        .expect("a session")
        .id;
    send(&store, &demo, "Hello");

    for session in [&fresh, &demo] {
        assert_eq!(
            store.begin_side_question(session),
            Err(StoreError::NothingToAsk)
        );
        assert_eq!(
            ask(&store, session, "Which word?", &[]),
            Err(StoreError::NothingToAsk)
        );
    }
    assert!(
        scripted.starts.lock().expect("starts").is_empty(),
        "no Claude Code is started"
    );
}

fn answered(question: &str, answer: &str) -> AnsweredSideQuestion {
    AnsweredSideQuestion {
        question: question.into(),
        answer: answer.into(),
    }
}

#[test]
fn a_side_question_carries_the_earlier_ones_with_their_answers() {
    let mut side = side_handshake();
    side.extend([
        message(&format!(
            "{SIDE_LINE}\n\n\
             Earlier side questions and their answers, oldest first:\n\n\
             <side-question>Which word?</side-question>\n<answer>PINEAPPLE</answer>\n\n\
             <side-question>How many letters?</side-question>\n<answer>Nine.</answer>\n\n\
             The side question:\n\nAnd backwards?"
        )),
        success("ELPPAENIP"),
    ]);
    let (scripted, driver) = claude(vec![Ok(answers("Remember PINEAPPLE", "OK.")), Ok(side)]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Remember PINEAPPLE");

    ask(
        &store,
        &session,
        "And backwards?",
        &[
            answered("Which word?", "PINEAPPLE"),
            answered("How many letters?", "Nine."),
        ],
    )
    .expect("asked");

    scripted.assert_followed();
}

#[test]
fn a_side_question_carries_only_the_newest_20_earlier_ones_oldest_first() {
    let kept: Vec<String> = (2..=21)
        .map(|n| {
            format!("<side-question>Question {n}?</side-question>\n<answer>Answer {n}.</answer>")
        })
        .collect();
    let mut side = side_handshake();
    side.extend([
        message(&format!(
            "{SIDE_LINE}\n\n\
             Earlier side questions and their answers, oldest first:\n\n{}\n\n\
             The side question:\n\nLast?",
            kept.join("\n\n")
        )),
        success("Done."),
    ]);
    let (scripted, driver) = claude(vec![Ok(answers("Remember PINEAPPLE", "OK.")), Ok(side)]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Remember PINEAPPLE");
    let earlier: Vec<AnsweredSideQuestion> = (1..=21)
        .map(|n| answered(&format!("Question {n}?"), &format!("Answer {n}.")))
        .collect();

    let events = ask(&store, &session, "Last?", &earlier).expect("asked");

    scripted.assert_followed();
    assert_eq!(events.last(), Some(&SideAnswerEvent::Finished));
}

#[test]
fn a_side_question_carries_no_more_earlier_ones_than_fit_its_budget() {
    let long = "x".repeat(SIDE_HISTORY_BUDGET / 2);
    let mut side = side_handshake();
    side.extend([
        message(&format!(
            "{SIDE_LINE}\n\n\
             Earlier side questions and their answers, oldest first:\n\n\
             <side-question>Third?</side-question>\n<answer>{long}</answer>\n\n\
             The side question:\n\nLast?"
        )),
        success("Done."),
    ]);
    let (scripted, driver) = claude(vec![Ok(answers("Remember PINEAPPLE", "OK.")), Ok(side)]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Remember PINEAPPLE");
    let earlier = [
        answered("First?", "Short."),
        answered("Second?", &long),
        answered("Third?", &long),
    ];

    ask(&store, &session, "Last?", &earlier).expect("asked");

    scripted.assert_followed();
}

/// A side question's Claude Code that is asked, then says nothing more and stays.
fn asked_and_silent() -> Vec<Step> {
    let mut side = side_handshake();
    side.push(Step::Expect(json!({ "type": "user" })));
    side
}

/// Waits for a side question to be sent to its Claude Code.
fn until_side_question_reaches(scripted: &Scripted) {
    until(
        "the side question to reach Claude Code",
        Duration::from_secs(10),
        || {
            let written = scripted.written.lock().expect("written");
            if written.iter().any(|frame| {
                frame["message"]["content"]
                    .as_str()
                    .is_some_and(|text| text.starts_with(SIDE_LINE))
            }) {
                Ok(())
            } else {
                Err(written.clone())
            }
        },
    );
}

#[test]
fn stopping_a_side_question_ends_it_while_claude_code_is_silent() {
    let (scripted, driver) = claude(vec![
        Ok(answers("Remember PINEAPPLE", "OK.")),
        Ok(asked_and_silent()),
    ]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Remember PINEAPPLE");

    let number = store.begin_side_question(&session).expect("admitted");

    let (done, ended) = std::sync::mpsc::channel();
    std::thread::scope(|scope| {
        scope.spawn(|| {
            let events = answer_admitted(&store, &session, number, "Which word?");
            let _ = done.send(events);
        });
        until_side_question_reaches(&scripted);
        store.stop_side_question(&session, number);

        let events = ended
            .recv_timeout(Duration::from_secs(5))
            .expect("the side question ended")
            .expect("asked");
        assert!(
            events.is_empty(),
            "a stopped answer sends nothing: {events:?}"
        );
    });
}

/// Asks a side question admitted as `number`, as the app's worker does, and answers what the
/// overlay was sent.
fn answer_admitted(
    store: &SessionStore,
    session: &str,
    number: u32,
    question: &str,
) -> Result<Vec<SideAnswerEvent>, StoreError> {
    let mut events = Vec::new();
    store.answer_side_question(session, number, question, &[], |event| {
        events.push(event.clone());
        true
    })?;
    Ok(events)
}

#[test]
fn a_side_question_stopped_before_its_claude_code_starts_starts_none() {
    let (scripted, driver) = claude(vec![Ok(answers("Remember PINEAPPLE", "OK."))]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Remember PINEAPPLE");
    let number = store.begin_side_question(&session).expect("admitted");

    store.stop_side_question(&session, number);
    let events = answer_admitted(&store, &session, number, "Which word?").expect("asked");

    assert!(events.is_empty(), "{events:?}");
    assert_eq!(scripted.starts.lock().expect("starts").len(), 1);
}

#[test]
fn a_side_question_stopped_while_its_claude_code_starts_is_never_sent() {
    let (scripted, driver) = claude(vec![
        Ok(answers("Remember PINEAPPLE", "OK.")),
        // Never answers `initialize`.
        Ok(vec![side_handshake().remove(0)]),
    ]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Remember PINEAPPLE");
    let number = store.begin_side_question(&session).expect("admitted");

    let (done, ended) = std::sync::mpsc::channel();
    std::thread::scope(|scope| {
        scope.spawn(|| {
            let _ = done.send(answer_admitted(&store, &session, number, "Which word?"));
        });
        scripted.assert_followed();
        store.stop_side_question(&session, number);

        let events = ended
            .recv_timeout(Duration::from_secs(5))
            .expect("the side question ended before Claude Code answered initialize")
            .expect("asked");
        assert!(events.is_empty(), "{events:?}");
    });
    let written = scripted.written.lock().expect("written");
    assert!(
        !written.iter().any(|frame| frame["type"] == "user"
            && frame["message"]["content"]
                .as_str()
                .is_some_and(|text| text.starts_with(SIDE_LINE))),
        "the question was never sent: {written:#?}"
    );
}

#[test]
fn stopping_one_side_question_does_not_stop_the_one_asked_after_it() {
    let mut side = side_handshake();
    side.extend([message(&format!("{SIDE_LINE}\n\nSecond?")), success("Two.")]);
    let (scripted, driver) = claude(vec![Ok(answers("Remember PINEAPPLE", "OK.")), Ok(side)]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Remember PINEAPPLE");
    let first = store.begin_side_question(&session).expect("admitted");
    let second = store.begin_side_question(&session).expect("admitted");

    // The worker of the first starts after the second was asked, and its stop comes late.
    let replaced = answer_admitted(&store, &session, first, "First?").expect("asked");
    store.stop_side_question(&session, first);
    let events = answer_admitted(&store, &session, second, "Second?").expect("asked");

    assert!(replaced.is_empty(), "{replaced:?}");
    scripted.assert_followed();
    assert_eq!(events.last(), Some(&SideAnswerEvent::Finished));
}

#[test]
fn archiving_or_deleting_a_session_stops_its_side_question_and_refuses_another() {
    for delete in [false, true] {
        let (scripted, driver) = claude(vec![
            Ok(answers("Remember PINEAPPLE", "OK.")),
            Ok(asked_and_silent()),
        ]);
        let store = store(&driver);
        let session = claude_session(&store);
        send(&store, &session, "Remember PINEAPPLE");

        let (done, ended) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let _ = done.send(ask(&store, &session, "Which word?", &[]));
            });
            until_side_question_reaches(&scripted);
            if delete {
                store.delete(&session).expect("deleted");
            } else {
                store.set_archived(&session, true).expect("archived");
            }

            let expected = if delete {
                StoreError::UnknownSession
            } else {
                StoreError::Archived
            };
            let asked = ended
                .recv_timeout(Duration::from_secs(5))
                .expect("the side question ended");
            assert_eq!(asked, Err(expected.clone()), "deleted: {delete}");
            assert_eq!(store.begin_side_question(&session), Err(expected));
        });
    }
}

#[test]
fn a_side_question_whose_claude_code_goes_silent_fails() {
    let (_scripted, driver) = claude_with(
        vec![
            Ok(answers("Remember PINEAPPLE", "OK.")),
            Ok(asked_and_silent()),
        ],
        |driver| driver.with_side_silence(Duration::from_millis(50)),
    );
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Remember PINEAPPLE");

    let events = ask(&store, &session, "Which word?", &[]).expect("asked");

    assert!(
        matches!(
            &events[..],
            [SideAnswerEvent::Failed {
                code: Some(ErrorCode::ClaudeStopped),
                ..
            }]
        ),
        "{events:?}"
    );
}

#[test]
fn every_tool_a_side_question_s_claude_asks_for_is_denied() {
    let mut side = side_handshake();
    side.extend([
        Step::Expect(json!({ "type": "user" })),
        Step::Play(json!({
            "type": "control_request",
            "request_id": "h1",
            "request": { "subtype": "hook_callback", "callback_id": "arden-no-tools", "input": { "hook_event_name": "PreToolUse", "tool_name": "Read" } }
        })),
        Step::Expect(json!({
            "type": "control_response",
            "response": {
                "subtype": "success",
                "request_id": "h1",
                "response": { "hookSpecificOutput": { "hookEventName": "PreToolUse", "permissionDecision": "deny" } }
            }
        })),
        Step::Play(json!({
            "type": "control_request",
            "request_id": "r2",
            "request": { "subtype": "can_use_tool", "tool_name": "Bash", "input": { "command": "ls" }, "tool_use_id": "toolu_1" }
        })),
        Step::Expect(json!({
            "type": "control_response",
            "response": { "subtype": "success", "request_id": "r2", "response": { "behavior": "deny" } }
        })),
        text_delta("From what I saw, PINEAPPLE."),
        success("From what I saw, PINEAPPLE."),
    ]);
    let (scripted, driver) = claude(vec![Ok(answers("Remember PINEAPPLE", "OK.")), Ok(side)]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Remember PINEAPPLE");

    let events = ask(&store, &session, "Read note.txt", &[]).expect("asked");

    scripted.assert_followed();
    assert_eq!(events.last(), Some(&SideAnswerEvent::Finished));
}

#[test]
fn a_side_question_with_claude_code_signed_out_fails_and_says_how_to_sign_in() {
    let recorded: Vec<Value> = SIGNED_OUT
        .lines()
        .map(|line| serde_json::from_str(line).expect("a frame"))
        .collect();
    let mut side = vec![
        side_handshake()[0].clone(),
        Step::Play(recorded[0].clone()),
        Step::Play(recorded[1].clone()),
        Step::Answer(recorded[2].clone()),
        Step::Expect(json!({ "type": "user" })),
    ];
    side.extend(recorded[3..].iter().cloned().map(Step::Play));
    let (scripted, driver) = claude(vec![Ok(answers("Remember PINEAPPLE", "OK.")), Ok(side)]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Remember PINEAPPLE");

    let events = ask(&store, &session, "Which word?", &[]).expect("asked");

    scripted.assert_followed();
    assert_eq!(
        events,
        [SideAnswerEvent::Failed {
            message: "Not logged in · Please run /login".into(),
            code: Some(ErrorCode::ClaudeSignedOut),
        }]
    );
}

#[test]
fn a_side_question_that_claude_code_ends_in_error_fails_with_its_words() {
    let mut side = side_handshake();
    side.extend([
        Step::Expect(json!({ "type": "user" })),
        Step::Play(json!({ "type": "result", "subtype": "error_during_execution", "is_error": true, "result": "Something broke" })),
    ]);
    let (scripted, driver) = claude(vec![Ok(answers("Remember PINEAPPLE", "OK.")), Ok(side)]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Remember PINEAPPLE");

    let events = ask(&store, &session, "Which word?", &[]).expect("asked");

    scripted.assert_followed();
    assert_eq!(
        events,
        [SideAnswerEvent::Failed {
            message: "Something broke".into(),
            code: Some(ErrorCode::ClaudeCouldNotAnswer),
        }]
    );
}

#[test]
fn a_side_answer_in_two_messages_shows_both_with_a_blank_line_between() {
    let mut side = side_handshake();
    side.extend([
        Step::Expect(json!({ "type": "user" })),
        stream(&json!({ "type": "message_start", "message": { "id": "msg_1" } })),
        text_delta("Let me look."),
        assistant(
            "msg_1",
            &json!([
                { "type": "text", "text": "Let me look." },
                { "type": "tool_use", "id": "toolu_1", "name": "Read", "input": { "file_path": "note.txt" } }
            ]),
        ),
        Step::Play(json!({
            "type": "control_request",
            "request_id": "h1",
            "request": { "subtype": "hook_callback", "callback_id": "arden-no-tools" }
        })),
        Step::Expect(json!({ "type": "control_response" })),
        assistant("msg_2", &json!([{ "type": "text", "text": "I can't read it; the word was PINEAPPLE." }])),
        success("I can't read it; the word was PINEAPPLE."),
    ]);
    let (scripted, driver) = claude(vec![Ok(answers("Remember PINEAPPLE", "OK.")), Ok(side)]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Remember PINEAPPLE");

    let events = ask(&store, &session, "What's in note.txt?", &[]).expect("asked");

    scripted.assert_followed();
    assert_eq!(
        events,
        [
            SideAnswerEvent::Text {
                text: "Let me look.".into()
            },
            SideAnswerEvent::Text {
                text: "\n\nI can't read it; the word was PINEAPPLE.".into()
            },
            SideAnswerEvent::Finished,
        ]
    );
}

#[test]
fn a_side_question_fails_with_what_to_do_when_claude_code_cannot_start() {
    let (_scripted, driver) = claude(vec![
        Ok(answers("Remember PINEAPPLE", "OK.")),
        Err(LaunchError::TooOld("2.1.100".into())),
    ]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Remember PINEAPPLE");

    let events = ask(&store, &session, "Which word?", &[]).expect("asked");

    assert!(
        matches!(
            &events[..],
            [SideAnswerEvent::Failed {
                code: Some(ErrorCode::ClaudeTooOld),
                ..
            }]
        ),
        "{events:?}"
    );
}

/// A `system` frame of Claude Code's, with `more` in it.
fn system(subtype: &str, more: &Value) -> Step {
    let mut frame = json!({ "type": "system", "subtype": subtype, "session_id": "c1" });
    if let (Some(frame), Some(more)) = (frame.as_object_mut(), more.as_object()) {
        frame.extend(more.clone());
    }
    Step::Play(frame)
}

/// What Claude Code sends when a background fork that Claude started finishes, with no message
/// sent (#220): the task's system frames, the fork's own frames, then a turn it starts by itself.
fn a_fork_finishes_and_claude_says_so(found: &str) -> Vec<Step> {
    vec![
        system("background_tasks_changed", &json!({})),
        system(
            "task_started",
            &json!({ "task_id": "t1", "tool_use_id": "toolu_fork", "subagent_type": "fork" }),
        ),
        Step::Play(json!({
            "type": "assistant",
            "message": { "id": "msg_fork", "role": "assistant", "content": [{ "type": "text", "text": "Forked work." }] },
            "parent_tool_use_id": "toolu_fork",
            "session_id": "c1"
        })),
        system(
            "task_updated",
            &json!({ "task_id": "t1", "status": "completed" }),
        ),
        system(
            "task_notification",
            &json!({ "task_id": "t1", "summary": found }),
        ),
        assistant("msg_self", &json!([{ "type": "text", "text": found }])),
        notification_result(found),
    ]
}

/// Waits until the session's turn at `number` is there and `ready` says it has come far enough,
/// and answers it.
fn until_turn(
    store: &SessionStore,
    session: &str,
    number: usize,
    ready: impl Fn(&Turn) -> bool,
) -> Turn {
    until(
        &format!("turn {number} to come that far"),
        Duration::from_secs(10),
        || {
            let turn = store
                .session(session)
                .expect("the session")
                .turns
                .get(number)
                .cloned();
            match turn {
                Some(turn) if ready(&turn) => Ok(turn),
                other => Err(other.map(Box::new)),
            }
        },
    )
}

fn over(turn: &Turn) -> bool {
    turn.status != TurnStatus::Running
}

fn background_work(summaries: &[&str]) -> TurnOrigin {
    TurnOrigin::BackgroundWork {
        summaries: summaries
            .iter()
            .map(|&summary| summary.to_owned())
            .collect(),
    }
}

/// What the store tells about its sessions, as it tells it.
fn told(store: &SessionStore) -> Arc<std::sync::Mutex<Vec<SessionEvent>>> {
    let events = Arc::new(std::sync::Mutex::new(Vec::new()));
    let hearing = Arc::clone(&events);
    store.on_events(Arc::new(move |event| {
        hearing.lock().expect("the events").push(event);
    }));
    events
}

/// The start of a session in which Claude forks work into the background and its first reply ends.
fn forks_the_search() -> Vec<Step> {
    let mut script = handshake();
    script.extend([
        message("Fork the search"),
        success("Started."),
        asks_for_context(),
    ]);
    script
}

#[test]
fn a_turn_claude_code_starts_by_itself_shows_in_the_session_with_the_summary_of_what_finished() {
    let mut script = forks_the_search();
    script.extend(a_fork_finishes_and_claude_says_so(
        "The fork found three files.",
    ));
    script.extend([
        message("Second"),
        assistant("msg_2", &json!([{ "type": "text", "text": "Two." }])),
        success("Two."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let events = told(&store);
    let session = claude_session(&store);

    send(&store, &session, "Fork the search");
    let own = until_turn(&store, &session, 1, over);
    send(&store, &session, "Second");

    scripted.assert_followed();
    assert_eq!(own.prompt, "");
    assert_eq!(
        own.origin,
        background_work(&["The fork found three files."])
    );
    assert_eq!(own.status, TurnStatus::Done);
    assert_eq!(
        texts(&own),
        [("text", "The fork found three files.".to_owned())]
    );
    assert!(!own.can_rewind());
    let second = turn(&store, &session, 2);
    assert_eq!(second.status, TurnStatus::Done);
    assert_eq!(second.origin, TurnOrigin::Message);
    assert_eq!(texts(&second), [("text", "Two.".to_owned())]);
    let events = events.lock().expect("the events");
    // Only the turn is told, not the whole session again: a long one would be sent whole.
    let Some(SessionEvent::TurnStarted {
        session_id,
        turn: started,
        updated_at,
    }) = events
        .iter()
        .find(|event| matches!(event, SessionEvent::TurnStarted { .. }))
    else {
        panic!("the turn is told: {events:#?}");
    };
    assert_eq!(session_id, &session);
    assert_eq!(updated_at, &started.started_at);
    assert_eq!(started.id, own.id);
    assert_eq!(started.status, TurnStatus::Running);
    assert_eq!(started.origin, own.origin);
    let streamed: Vec<&TurnEvent> = events
        .iter()
        .filter_map(|event| match event {
            SessionEvent::TurnChanged {
                session_id, event, ..
            } if session_id == &session => Some(event),
            _ => None,
        })
        .collect();
    assert!(
        streamed.iter().any(
            |event| matches!(event, TurnEvent::ItemAdded { turn_id, .. } if turn_id == &own.id)
        ),
        "{streamed:#?}"
    );
    assert_eq!(
        streamed.last(),
        Some(&&TurnEvent::Finished {
            turn_id: own.id.clone()
        })
    );
}

#[test]
fn no_turn_shows_for_an_empty_result_claude_code_sends_by_itself() {
    let mut script = forks_the_search();
    script.extend([
        Step::Play(json!({
            "type": "system",
            "subtype": "task_notification",
            "task_id": "t1",
            "status": "completed",
            "summary": "Answered with a later one.",
            "session_id": "c1"
        })),
        notification_result(""),
        message("Second"),
        assistant("msg_2", &json!([{ "type": "text", "text": "Two." }])),
        success("Two."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Fork the search");
    send(&store, &session, "Second");

    scripted.assert_followed();
    let turns = store.session(&session).expect("the session").turns;
    assert_eq!(turns.len(), 2, "{turns:#?}");
    assert_eq!(texts(&turns[1]), [("text", "Two.".to_owned())]);
}

#[test]
fn a_message_sent_while_claude_code_runs_a_turn_by_itself_waits_for_it_and_gets_a_turn_of_its_own()
{
    let mut script = forks_the_search();
    script.extend([
        assistant(
            "msg_self",
            &json!([{ "type": "text", "text": "The fork found three files." }]),
        ),
        message("Second"),
        notification_result("The fork found three files."),
        assistant("msg_2", &json!([{ "type": "text", "text": "Two." }])),
        success("Two."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Fork the search");
    until_turn(&store, &session, 1, |own| !texts(own).is_empty());
    send(&store, &session, "Second");
    let own = until_turn(&store, &session, 1, over);

    scripted.assert_followed();
    assert_eq!(own.status, TurnStatus::Done);
    assert_eq!(
        texts(&own),
        [("text", "The fork found three files.".to_owned())]
    );
    let second = turn(&store, &session, 2);
    assert_eq!(second.prompt, "Second");
    assert_eq!(second.status, TurnStatus::Done);
    assert_eq!(texts(&second), [("text", "Two.".to_owned())]);
}

/// Claude Code's request to run the tests, in a turn it started by itself.
fn asks_to_run_the_tests_by_itself() -> Vec<Step> {
    vec![
        assistant(
            "msg_self",
            &json!([{ "type": "tool_use", "id": "toolu_self", "name": "Bash", "input": { "command": "npm test" } }]),
        ),
        Step::Play(json!({
            "type": "control_request",
            "request_id": "r-self",
            "request": {
                "subtype": "can_use_tool",
                "tool_name": "Bash",
                "input": { "command": "npm test" },
                "tool_use_id": "toolu_self",
                "permission_suggestions": []
            }
        })),
    ]
}

fn waiting_approval(turn: &Turn) -> Option<String> {
    turn.items.iter().find_map(|item| match item {
        Item::Approval {
            id,
            state: ApprovalState::Waiting,
            ..
        } => Some(id.clone()),
        _ => None,
    })
}

#[test]
fn an_approval_request_in_a_turn_claude_code_starts_by_itself_waits_for_the_person() {
    let mut script = forks_the_search();
    script.extend(asks_to_run_the_tests_by_itself());
    script.extend([
        Step::Expect(json!({
            "type": "control_response",
            "response": { "request_id": "r-self", "response": { "behavior": "allow" } }
        })),
        tool_result("toolu_self", "All 12 tests passed.", false),
        assistant(
            "msg_self_2",
            &json!([{ "type": "text", "text": "The tests pass." }]),
        ),
        notification_result("The tests pass."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Fork the search");
    let waiting = until_turn(&store, &session, 1, |own| waiting_approval(own).is_some());
    let item = waiting_approval(&waiting).expect("a request that waits");
    store
        .answer(&session, &item, Answer::Allow)
        .expect("answered");
    let own = until_turn(&store, &session, 1, over);

    scripted.assert_followed();
    assert_eq!(own.status, TurnStatus::Done);
    assert!(
        matches!(
            approval_of(&own),
            Item::Approval {
                state: ApprovalState::Allowed,
                ..
            }
        ),
        "{:#?}",
        own.items
    );
    assert_eq!(texts(&own), [("text", "The tests pass.".to_owned())]);
}

#[test]
fn questions_in_a_turn_claude_code_starts_by_itself_wait_for_the_person() {
    let mut script = forks_the_search();
    script.extend([
        assistant(
            "msg_self",
            &json!([{ "type": "tool_use", "id": "toolu_self_q", "name": "AskUserQuestion", "input": two_questions() }]),
        ),
        Step::Play(json!({
            "type": "control_request",
            "request_id": "r-self-q",
            "request": { "subtype": "can_use_tool", "tool_name": "AskUserQuestion", "input": two_questions(), "tool_use_id": "toolu_self_q" }
        })),
        Step::Expect(json!({
            "type": "control_response",
            "response": {
                "request_id": "r-self-q",
                "response": {
                    "behavior": "allow",
                    "updatedInput": {
                        "questions": two_questions()["questions"],
                        "answers": {
                            "Which library should the app use?": "React",
                            "Which checks should run?": "Tests"
                        }
                    }
                }
            }
        })),
        tool_result("toolu_self_q", "The person answered.", false),
        assistant("msg_self_2", &json!([{ "type": "text", "text": "React it is." }])),
        notification_result("React it is."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);
    let waiting_questions = |turn: &Turn| {
        turn.items.iter().find_map(|item| match item {
            Item::Questions {
                id,
                state: QuestionState::Waiting,
                ..
            } => Some(id.clone()),
            _ => None,
        })
    };

    send(&store, &session, "Fork the search");
    let waiting = until_turn(&store, &session, 1, |own| waiting_questions(own).is_some());
    let item = waiting_questions(&waiting).expect("questions that wait");
    store
        .answer_questions(
            &session,
            &item,
            vec![
                answer("Which library should the app use?", "React"),
                answer("Which checks should run?", "Tests"),
            ],
        )
        .expect("answered");
    let own = until_turn(&store, &session, 1, over);

    scripted.assert_followed();
    assert_eq!(own.status, TurnStatus::Done);
    assert!(
        own.items.iter().any(|item| matches!(
            item,
            Item::Questions {
                state: QuestionState::Answered,
                ..
            }
        )),
        "{:#?}",
        own.items
    );
    assert_eq!(texts(&own), [("text", "React it is.".to_owned())]);
}

#[test]
fn stop_stops_a_turn_claude_code_starts_by_itself_and_the_next_message_is_answered() {
    let mut script = forks_the_search();
    script.extend([
        stream(&json!({ "type": "message_start", "message": { "id": "msg_self" } })),
        stream(&json!({ "type": "content_block_start", "index": 0, "content_block": { "type": "text", "text": "" } })),
        stream(&json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "The fork " } })),
        Step::Expect(json!({ "type": "control_request", "request": { "subtype": "interrupt" } })),
        Step::Answer(json!({ "type": "control_response", "response": { "subtype": "success", "response": { "still_queued": [] } } })),
        stream(&json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "found" } })),
        Step::Play(json!({
            "type": "result",
            "subtype": "error_during_execution",
            "is_error": true,
            "result": "",
            "origin": { "kind": "task-notification", "runId": "run-1" },
            "session_id": "c1"
        })),
        message("Next"),
        assistant("msg_2", &json!([{ "type": "text", "text": "Two." }])),
        success("Two."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Fork the search");
    until_turn(&store, &session, 1, |own| !texts(own).is_empty());
    store.stop_turn(&session).expect("stopped");
    let stopped = until_turn(&store, &session, 1, over);
    send(&store, &session, "Next");

    scripted.assert_followed();
    assert_eq!(stopped.status, TurnStatus::Stopped);
    assert_eq!(
        texts(&turn(&store, &session, 1)),
        [("text", "The fork ".to_owned())],
        "the stopped turn's late frames changed nothing"
    );
    let next = turn(&store, &session, 2);
    assert_eq!(next.status, TurnStatus::Done);
    assert_eq!(texts(&next), [("text", "Two.".to_owned())]);
    assert_eq!(scripted.starts.lock().expect("starts").len(), 1);
}

#[test]
fn a_turn_claude_code_started_by_itself_shows_only_what_finished_in_the_background_since_the_last()
{
    let system = |frame: Value| Step::Play(frame);
    let mut script = handshake();
    script.extend([
        message("Run the tests"),
        // Claude Code calls a command run in the foreground a task too.
        system(json!({
            "type": "system", "subtype": "task_started", "task_id": "t-fg",
            "is_backgrounded": false, "session_id": "c1"
        })),
        system(json!({
            "type": "system", "subtype": "task_notification", "task_id": "t-fg",
            "status": "completed", "summary": "Ran npm test", "session_id": "c1"
        })),
        // Work that finishes during a reply joins it.
        system(json!({
            "type": "system", "subtype": "task_notification", "task_id": "t-joined",
            "status": "completed", "summary": "Joined the reply", "session_id": "c1"
        })),
        Step::Play(json!({
            "type": "user",
            "message": { "role": "user", "content": "<task-notification>done</task-notification>" },
            "parent_tool_use_id": null,
            "session_id": "c1",
            "uuid": "notification-1",
            "isReplay": true,
            "origin": { "kind": "task-notification", "runId": "run-1" }
        })),
        success("Ran."),
        asks_for_context(),
    ]);
    script.extend(a_fork_finishes_and_claude_says_so(
        "The fork found three files.",
    ));
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Run the tests");
    let own = until_turn(&store, &session, 1, over);

    scripted.assert_followed();
    assert_eq!(
        own.origin,
        background_work(&["The fork found three files."])
    );
}

#[test]
fn a_turn_claude_code_started_by_itself_leaves_out_its_ambient_work_and_tells_each_end_once() {
    let mut script = forks_the_search();
    script.extend([
        // Claude Code's own work, marked on its end, or only in the set it listed.
        system(
            "task_notification",
            &json!({ "task_id": "t-dream", "status": "completed", "summary": "Dreamt.", "ambient": true }),
        ),
        system(
            "background_tasks_changed",
            &json!({ "tasks": [
                { "task_id": "t-memory", "task_type": "local_agent", "description": "Memory", "ambient": true },
            ] }),
        ),
        system(
            "task_notification",
            &json!({ "task_id": "t-memory", "status": "completed", "summary": "Remembered." }),
        ),
        // The same end, told twice.
        system(
            "task_notification",
            &json!({ "task_id": "t-lint", "status": "completed", "summary": "Lint passed." }),
        ),
        system(
            "task_notification",
            &json!({ "task_id": "t-lint", "status": "completed", "summary": "Lint passed." }),
        ),
        system(
            "task_notification",
            &json!({ "task_id": "t-dream", "status": "completed", "summary": "Dreamt." }),
        ),
    ]);
    script.extend(a_fork_finishes_and_claude_says_so(
        "The fork found three files.",
    ));
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Fork the search");
    let own = until_turn(&store, &session, 1, over);

    scripted.assert_followed();
    assert_eq!(
        own.origin,
        background_work(&["Lint passed.", "The fork found three files."])
    );
    let work = store.background_work(&session).expect("the session");
    let finished: Vec<&str> = work.finished.iter().map(|task| task.id.as_str()).collect();
    assert_eq!(finished, ["t1", "t-lint"]);
}

#[test]
fn a_turn_claude_code_started_by_itself_cannot_be_rewound_to_and_one_after_it_resumes_at_its_end() {
    let mut script = handshake();
    script.extend([
        message("Fork the search"),
        replayed("Fork the search", "user-a"),
        entry(
            "msg_1",
            &json!([{ "type": "text", "text": "Started." }]),
            "entry-a1",
        ),
        success("Started."),
        asks_for_context(),
        entry(
            "msg_self",
            &json!([{ "type": "text", "text": "Found three files." }]),
            "entry-self",
        ),
        notification_result("Found three files."),
        message("Again"),
        replayed("Again", "user-b"),
        entry(
            "msg_2",
            &json!([{ "type": "text", "text": "Hi again." }]),
            "entry-b1",
        ),
        success("Hi again."),
        asks_for_context(),
    ]);
    let mut resumed = handshake();
    resumed.extend([message("Once more"), success("Once more.")]);
    let (scripted, driver) = claude(vec![Ok(script), Ok(resumed)]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Fork the search");
    let own = until_turn(&store, &session, 1, over);
    send(&store, &session, "Again");
    let again = turn(&store, &session, 2).id;

    let refused = store.preview_rewind(&session, &own.id);
    store
        .rewind(&session, &again, crate::rewind::RewindScope::TurnsOnly)
        .expect("rewound");
    send(&store, &session, "Once more");

    scripted.assert_followed();
    assert!(
        matches!(refused, Err(StoreError::NotRewindable(_))),
        "{refused:?}"
    );
    assert_eq!(own.rewind.last_entry.as_deref(), Some("entry-self"));
    let starts = scripted.starts.lock().expect("starts");
    let Conversation::New(id) = &starts[0].conversation else {
        panic!("a new conversation first: {:?}", starts[0].conversation);
    };
    assert_eq!(
        starts[1].conversation,
        Conversation::ResumeAt {
            id: id.clone(),
            entry: "entry-self".into()
        }
    );
}

#[test]
fn a_turn_claude_code_started_by_itself_is_saved_like_any_turn() {
    let folder = tempfile::tempdir().expect("a folder");
    let file = folder.path().join("sessions.db");
    let mut script = forks_the_search();
    script.extend(a_fork_finishes_and_claude_says_so(
        "The fork found three files.",
    ));
    let (scripted, driver) = claude(vec![Ok(script)]);
    let playground = playground::describe(Path::new(FOLDER));
    let agents = Agents {
        demo: Arc::new(DemoDriver::instant()),
        claude: driver.clone(),
    };
    let session = {
        let store = SessionStore::open(&file, &playground, &agents).store;
        let session = claude_session(&store);
        send(&store, &session, "Fork the search");
        until_turn(&store, &session, 1, over);
        session
    };

    let again = SessionStore::open(&file, &playground, &agents).store;

    scripted.assert_followed();
    let own = turn(&again, &session, 1);
    assert_eq!(own.prompt, "");
    assert_eq!(own.status, TurnStatus::Done);
    assert_eq!(
        own.origin,
        background_work(&["The fork found three files."])
    );
    assert_eq!(
        texts(&own),
        [("text", "The fork found three files.".to_owned())]
    );
}

/// Only the flag. That a message sent while Claude Code runs a turn by itself waits for that turn
/// and gets one of its own is
/// `a_message_sent_while_claude_code_runs_a_turn_by_itself_waits_for_it_and_gets_a_turn_of_its_own`.
#[test]
fn each_message_is_sent_with_priority_later() {
    let mut script = handshake();
    script.extend([
        Step::Expect(json!({
            "type": "user",
            "message": { "role": "user", "content": "First" },
            "priority": "later"
        })),
        success("One."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "First");

    scripted.assert_followed();
}

/// The end of a turn Claude Code started by itself for finished background work (ADR 0077).
fn notification_result(text: &str) -> Step {
    Step::Play(json!({
        "type": "result",
        "subtype": "success",
        "is_error": false,
        "result": text,
        "num_turns": 0,
        "origin": { "kind": "task-notification", "runId": "run-1" },
        "session_id": "c1"
    }))
}

#[test]
fn the_end_of_a_turn_claude_code_started_by_itself_never_ends_a_reply() {
    let mut script = handshake();
    script.extend([
        message("First"),
        notification_result(""),
        assistant("msg_1", &json!([{ "type": "text", "text": "One." }])),
        success("One."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "First");

    scripted.assert_followed();
    let first = turn(&store, &session, 0);
    assert_eq!(first.status, TurnStatus::Done);
    assert_eq!(texts(&first), [("text", "One.".to_owned())]);
}

#[test]
fn background_work_that_finishes_during_a_reply_keeps_the_person_s_message_to_rewind_to() {
    let mut script = handshake();
    script.extend([
        message("Look around"),
        replayed("Look around", "user-a"),
        entry(
            "msg_1",
            &json!([{ "type": "text", "text": "Looking." }]),
            "entry-a1",
        ),
        // Claude Code hands Claude the finished work inside the reply, as the person's own message
        // is replayed (ADR 0077).
        Step::Play(json!({
            "type": "user",
            "message": { "role": "user", "content": "<task-notification>done</task-notification>" },
            "parent_tool_use_id": null,
            "session_id": "c1",
            "uuid": "notification-1",
            "isReplay": true,
            "origin": { "kind": "task-notification", "runId": "run-1" }
        })),
        entry(
            "msg_2",
            &json!([{ "type": "text", "text": "Done." }]),
            "entry-a2",
        ),
        success("Done."),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Look around");

    scripted.assert_followed();
    assert_eq!(
        turn(&store, &session, 0).rewind,
        rewind_ids("user-a", "entry-a2")
    );
}

/// Claude Code starts a task: background work unless `more` says it runs in the foreground.
fn task_started(id: &str, task_type: &str, description: &str, more: &Value) -> Step {
    let mut fields = json!({ "task_id": id, "task_type": task_type, "description": description });
    if let (Some(fields), Some(more)) = (fields.as_object_mut(), more.as_object()) {
        fields.extend(more.clone());
    }
    system("task_started", &fields)
}

/// A task as `background_tasks_changed` lists it.
fn listed(id: &str, task_type: &str, description: &str) -> Value {
    json!({ "task_id": id, "task_type": task_type, "description": description })
}

/// What runs in the background, by id, kind and description.
fn running(work: &BackgroundWork) -> Vec<(String, TaskKind, String)> {
    work.running
        .iter()
        .map(|task| (task.id.clone(), task.kind, task.description.clone()))
        .collect()
}

fn server_running() -> Vec<(String, TaskKind, String)> {
    vec![(
        "t-server".to_owned(),
        TaskKind::Command,
        "npm run dev".to_owned(),
    )]
}

/// The set Claude Code sends. What a single task's frame changes at once, without a set after it,
/// is `a_task_that_ends_or_moves_to_the_foreground_leaves_what_runs_at_once_without_a_new_set`.
#[test]
fn the_session_keeps_the_background_work_claude_code_reports_without_foreground_or_ambient_tasks() {
    let mut script = handshake();
    script.extend([
        message("Start the server"),
        task_started(
            "t-server",
            "local_bash",
            "npm run dev",
            &json!({ "is_backgrounded": true }),
        ),
        task_started(
            "t-test",
            "local_bash",
            "npm test",
            &json!({ "is_backgrounded": false }),
        ),
        task_started("t-dream", "local_agent", "Dreaming", &json!({})),
        system(
            "background_tasks_changed",
            &json!({ "tasks": [
                listed("t-server", "local_bash", "npm run dev"),
                { "task_id": "t-dream", "task_type": "local_agent", "description": "Dreaming", "ambient": true },
            ] }),
        ),
        success("Started."),
        asks_for_context(),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let events = told(&store);
    let session = claude_session(&store);

    send(&store, &session, "Start the server");

    scripted.assert_followed();
    let work = store.background_work(&session).expect("the session");
    assert_eq!(running(&work), server_running());
    assert!(work.finished.is_empty());
    let events = events.lock().expect("the events");
    assert!(
        events.iter().any(|event| matches!(
            event,
            SessionEvent::BackgroundWorkChanged { session_id, work: told }
                if session_id == &session && told == &work
        )),
        "{events:#?}"
    );
}

/// What the session was told of its background work, each time: the ids of what ran, and of what
/// ended.
fn told_work(
    events: &std::sync::Mutex<Vec<SessionEvent>>,
    session: &str,
) -> Vec<(Vec<String>, Vec<String>)> {
    events
        .lock()
        .expect("the events")
        .iter()
        .filter_map(|event| match event {
            SessionEvent::BackgroundWorkChanged { session_id, work } if session_id == session => {
                Some((
                    work.running.iter().map(|task| task.id.clone()).collect(),
                    work.finished.iter().map(|task| task.id.clone()).collect(),
                ))
            }
            _ => None,
        })
        .collect()
}

#[test]
fn a_task_that_ends_or_moves_to_the_foreground_leaves_what_runs_at_once_without_a_new_set() {
    let mut script = handshake();
    script.extend([
        message("Start everything"),
        task_started("t-server", "local_bash", "npm run dev", &json!({})),
        task_started("t-lint", "local_bash", "npm run lint", &json!({})),
        task_started("t-watch", "local_bash", "npm run watch", &json!({})),
        system(
            "background_tasks_changed",
            &json!({ "tasks": [
                listed("t-server", "local_bash", "npm run dev"),
                listed("t-lint", "local_bash", "npm run lint"),
                listed("t-watch", "local_bash", "npm run watch"),
            ] }),
        ),
        system(
            "task_updated",
            &json!({ "task_id": "t-lint", "patch": { "status": "completed", "end_time": 1 } }),
        ),
        system(
            "task_updated",
            &json!({ "task_id": "t-watch", "patch": { "is_backgrounded": false } }),
        ),
        // Frames that change nothing tell nothing.
        task_started(
            "t-test",
            "local_bash",
            "npm test",
            &json!({ "is_backgrounded": false }),
        ),
        system(
            "background_tasks_changed",
            &json!({ "tasks": [listed("t-server", "local_bash", "npm run dev")] }),
        ),
        success("Started."),
        asks_for_context(),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let events = told(&store);
    let session = claude_session(&store);

    send(&store, &session, "Start everything");

    scripted.assert_followed();
    let ids = |list: &[&str]| -> Vec<String> { list.iter().map(|&id| id.to_owned()).collect() };
    assert_eq!(
        told_work(&events, &session),
        [
            (ids(&["t-server", "t-lint", "t-watch"]), ids(&[])),
            (ids(&["t-server", "t-watch"]), ids(&[])),
            (ids(&["t-server"]), ids(&[])),
        ]
    );
}

#[test]
fn a_foreground_command_moved_to_the_background_is_background_work_from_then_on() {
    let mut script = handshake();
    script.extend([
        message("Build it"),
        task_started(
            "t-build",
            "local_bash",
            "npm run build",
            &json!({ "is_backgrounded": false }),
        ),
        system(
            "task_updated",
            &json!({ "task_id": "t-build", "patch": { "is_backgrounded": true } }),
        ),
        system(
            "background_tasks_changed",
            &json!({ "tasks": [listed("t-build", "local_bash", "npm run build")] }),
        ),
        success("It builds in the background."),
        asks_for_context(),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Build it");

    scripted.assert_followed();
    let work = store.background_work(&session).expect("the session");
    assert_eq!(
        running(&work),
        [(
            "t-build".to_owned(),
            TaskKind::Command,
            "npm run build".to_owned()
        )]
    );
}

/// Claude Code says a task ended, as `status` says, with its summary.
fn task_ended(id: &str, status: &str, summary: &str) -> [Step; 2] {
    let updated_status = if status == "stopped" {
        "killed"
    } else {
        status
    };
    [
        system(
            "task_updated",
            &json!({ "task_id": id, "patch": { "status": updated_status, "end_time": 1 } }),
        ),
        system(
            "task_notification",
            &json!({ "task_id": id, "status": status, "summary": summary }),
        ),
    ]
}

#[test]
fn what_ended_is_kept_newest_first_with_its_summary_and_how_it_ended() {
    let mut script = handshake();
    script.extend([
        message("Check everything"),
        task_started("t-lint", "local_bash", "npm run lint", &json!({})),
        task_started("t-review", "local_agent", "Review the diff", &json!({})),
        task_started("t-flow", "local_workflow", "Release checks", &json!({})),
        task_started(
            "t-test",
            "local_bash",
            "npm test",
            &json!({ "is_backgrounded": false }),
        ),
        system(
            "background_tasks_changed",
            &json!({ "tasks": [
                listed("t-lint", "local_bash", "npm run lint"),
                listed("t-review", "local_agent", "Review the diff"),
                listed("t-flow", "local_workflow", "Release checks"),
            ] }),
        ),
    ]);
    script.extend(task_ended("t-lint", "completed", "Lint passed."));
    script.extend(task_ended("t-test", "completed", "12 tests passed."));
    script.extend(task_ended("t-review", "failed", "The review hit an error."));
    script.extend(task_ended("t-flow", "stopped", "Release checks stopped."));
    script.extend([
        system("background_tasks_changed", &json!({ "tasks": [] })),
        system(
            "task_notification",
            &json!({ "task_id": "t-dream", "status": "completed", "summary": "Dreamt.", "ambient": true }),
        ),
        success("Checked."),
        asks_for_context(),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Check everything");

    scripted.assert_followed();
    let work = store.background_work(&session).expect("the session");
    assert!(work.running.is_empty(), "{work:#?}");
    assert_eq!(
        work.finished,
        [
            FinishedTask {
                id: "t-flow".into(),
                description: "Release checks".into(),
                kind: TaskKind::Workflow,
                ended: TaskEnd::Stopped,
                summary: "Release checks stopped.".into(),
            },
            FinishedTask {
                id: "t-review".into(),
                description: "Review the diff".into(),
                kind: TaskKind::Subagent,
                ended: TaskEnd::Failed,
                summary: "The review hit an error.".into(),
            },
            FinishedTask {
                id: "t-lint".into(),
                description: "npm run lint".into(),
                kind: TaskKind::Command,
                ended: TaskEnd::Completed,
                summary: "Lint passed.".into(),
            },
        ]
    );
}

#[test]
fn a_task_that_ends_without_a_status_arden_code_knows_ended_unknown_not_completed() {
    let mut script = handshake();
    script.extend([
        message("Check everything"),
        task_started("t-lint", "local_bash", "npm run lint", &json!({})),
        task_started("t-build", "local_bash", "npm run build", &json!({})),
        system(
            "task_notification",
            &json!({ "task_id": "t-lint", "summary": "Lint ended." }),
        ),
        system(
            "task_notification",
            &json!({ "task_id": "t-build", "status": "timed_out", "summary": "Build ended." }),
        ),
        success("Checked."),
        asks_for_context(),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Check everything");

    scripted.assert_followed();
    let work = store.background_work(&session).expect("the session");
    let ended: Vec<(&str, TaskEnd)> = work
        .finished
        .iter()
        .map(|task| (task.id.as_str(), task.ended))
        .collect();
    assert_eq!(
        ended,
        [("t-build", TaskEnd::Unknown), ("t-lint", TaskEnd::Unknown)]
    );
}

/// Waits until the session's background work is as `ready` says, and answers it.
fn until_work(
    store: &SessionStore,
    session: &str,
    ready: impl Fn(&BackgroundWork) -> bool,
) -> BackgroundWork {
    until(
        "the background work to come to that",
        Duration::from_secs(10),
        || {
            let work = store.background_work(session).expect("the session");
            if ready(&work) { Ok(work) } else { Err(work) }
        },
    )
}

/// A session whose Claude Code runs the dev server in the background, once its reply has ended.
fn runs_the_server() -> Vec<Step> {
    let mut script = handshake();
    script.extend([
        message("Start the server"),
        task_started("t-server", "local_bash", "npm run dev", &json!({})),
        system(
            "background_tasks_changed",
            &json!({ "tasks": [listed("t-server", "local_bash", "npm run dev")] }),
        ),
        success("Started."),
        asks_for_context(),
    ]);
    script
}

#[test]
fn stop_sends_claude_code_the_documented_stop_task_and_the_task_ends_as_stopped() {
    let mut script = runs_the_server();
    script.extend([
        Step::Expect(json!({
            "type": "control_request",
            "request": { "subtype": "stop_task", "task_id": "t-server" }
        })),
        Step::Answer(json!({ "type": "control_response", "response": { "subtype": "success" } })),
    ]);
    script.extend(task_ended(
        "t-server",
        "stopped",
        "The dev server was stopped.",
    ));
    script.push(system("background_tasks_changed", &json!({ "tasks": [] })));
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Start the server");

    store
        .stop_background_task(&session, "t-server")
        .expect("asked");

    let work = until_work(&store, &session, |work| !work.finished.is_empty());
    scripted.assert_followed();
    assert!(work.running.is_empty(), "{work:#?}");
    assert_eq!(work.finished[0].ended, TaskEnd::Stopped);
    assert_eq!(work.finished[0].summary, "The dev server was stopped.");
}

#[test]
fn a_stop_claude_code_refuses_says_why_and_the_task_still_runs() {
    let mut script = runs_the_server();
    script.extend([
        Step::Expect(json!({
            "type": "control_request",
            "request": { "subtype": "stop_task", "task_id": "t-server" }
        })),
        Step::Answer(json!({
            "type": "control_response",
            "response": { "subtype": "error", "error": "No task found with ID: t-server" }
        })),
    ]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Start the server");

    let refused = store.stop_background_task(&session, "t-server");

    scripted.assert_followed();
    assert_eq!(
        refused,
        Err(StoreError::NotStopped(
            "No task found with ID: t-server".to_owned()
        ))
    );
    let work = store.background_work(&session).expect("the session");
    assert_eq!(running(&work), server_running());
}

#[test]
fn a_stop_claude_code_does_not_answer_in_time_is_not_taken_for_one_that_worked() {
    let mut script = runs_the_server();
    script.push(Step::Expect(json!({
        "type": "control_request",
        "request": { "subtype": "stop_task", "task_id": "t-server" }
    })));
    let (scripted, driver) = claude_with(vec![Ok(script)], |driver| {
        driver.with_stop_patience(Duration::from_millis(50))
    });
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Start the server");

    let unanswered = store.stop_background_task(&session, "t-server");

    scripted.assert_followed();
    assert!(
        matches!(unanswered, Err(StoreError::NotStopped(_))),
        "{unanswered:?}"
    );
}

#[test]
fn background_work_is_asked_of_a_session_that_is_there() {
    let (_, driver) = claude(vec![]);
    let store = store(&driver);

    assert_eq!(
        store.background_work("nope"),
        Err(StoreError::UnknownSession)
    );
    assert_eq!(
        store.stop_background_task("nope", "t1"),
        Err(StoreError::UnknownSession)
    );
    let session = claude_session(&store);
    assert_eq!(
        store.background_work(&session),
        Ok(BackgroundWork::default())
    );
}

#[test]
fn what_ran_ends_with_claude_code_and_the_work_starts_empty_when_it_starts_again() {
    let mut first = handshake();
    first.extend([
        message("Start the server"),
        task_started("t-lint", "local_bash", "npm run lint", &json!({})),
        task_started("t-server", "local_bash", "npm run dev", &json!({})),
        system(
            "background_tasks_changed",
            &json!({ "tasks": [
                listed("t-lint", "local_bash", "npm run lint"),
                listed("t-server", "local_bash", "npm run dev"),
            ] }),
        ),
    ]);
    first.extend(task_ended("t-lint", "completed", "Lint passed."));
    first.extend([
        system(
            "background_tasks_changed",
            &json!({ "tasks": [listed("t-server", "local_bash", "npm run dev")] }),
        ),
        success("Started."),
        asks_for_context(),
    ]);
    let (scripted, driver) = claude(vec![Ok(first), Ok(answers("Hello", "Hi."))]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Start the server");
    assert_eq!(
        running(&store.background_work(&session).expect("the session")),
        server_running()
    );

    store.restart_agent(&session).expect("restarted");

    let ended = store.background_work(&session).expect("the session");
    assert!(ended.running.is_empty(), "{ended:#?}");
    assert_eq!(ended.finished.len(), 1, "what finished stays: {ended:#?}");
    send(&store, &session, "Hello");
    scripted.assert_followed();
    assert_eq!(
        store.background_work(&session),
        Ok(BackgroundWork::default())
    );
}

/// Twice the 40 ms idle end the tests' drivers use: a Claude Code last heard from just now is idle
/// by then, with room for what it said last to have been taken in.
fn twice_the_idle_end() -> Duration {
    Duration::from_millis(80)
}

/// A driver that ends a session's Claude Code after a short time with nothing to do.
fn claude_with_idle_end(
    scripts: Vec<Result<Vec<Step>, LaunchError>>,
) -> (Arc<Scripted>, Arc<ClaudeDriver>) {
    let scripted = Arc::new(Scripted::new(scripts));
    let driver = ClaudeDriver::with_idle_end(scripted.clone(), Duration::from_millis(40))
        .with_context_patience(Duration::from_millis(20));
    (scripted, Arc::new(driver))
}

#[test]
fn a_claude_code_with_background_work_running_is_never_idle() {
    let mut script = runs_the_server();
    script.extend([message("Is it up?"), success("It is.")]);
    let (scripted, driver) = claude_with_idle_end(vec![Ok(script)]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Start the server");

    // After the idle end, and a look by the idle sweeper, the server still runs, in the same
    // Claude Code.
    assert!(driver.idle_sweep_since(Instant::now() + twice_the_idle_end()));
    send(&store, &session, "Is it up?");

    scripted.assert_followed();
    assert_eq!(scripted.starts.lock().expect("starts").len(), 1);
    assert_eq!(
        running(&store.background_work(&session).expect("the session")),
        server_running()
    );
}

#[test]
fn a_claude_code_whose_background_work_ended_is_ended_once_idle() {
    let mut first = runs_the_server();
    first.extend([
        Step::Expect(json!({
            "type": "control_request",
            "request": { "subtype": "stop_task", "task_id": "t-server" }
        })),
        Step::Answer(json!({ "type": "control_response", "response": { "subtype": "success" } })),
    ]);
    first.extend(task_ended(
        "t-server",
        "stopped",
        "The dev server was stopped.",
    ));
    first.push(system("background_tasks_changed", &json!({ "tasks": [] })));
    let (scripted, driver) = claude_with_idle_end(vec![Ok(first), Ok(answers("Hello", "Hi."))]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Start the server");
    assert!(driver.idle_sweep_since(Instant::now() + twice_the_idle_end()));

    // The server's Claude Code is still there to stop it.
    store
        .stop_background_task(&session, "t-server")
        .expect("asked");
    until_work(&store, &session, |work| work.running.is_empty());
    assert!(driver.idle_sweep_since(Instant::now() + twice_the_idle_end()));
    send(&store, &session, "Hello");

    scripted.assert_followed();
    assert!(matches!(
        &conversations(&scripted)[..],
        [Conversation::New(_), Conversation::Resume(_)]
    ));
}

#[test]
fn a_claude_code_running_only_its_own_ambient_work_is_ended_once_idle() {
    let mut first = handshake();
    first.extend([
        message("Hello"),
        task_started("t-dream", "local_agent", "Dreaming", &json!({})),
        system(
            "background_tasks_changed",
            &json!({ "tasks": [
                { "task_id": "t-dream", "task_type": "local_agent", "description": "Dreaming", "ambient": true },
            ] }),
        ),
        success("Hi."),
        asks_for_context(),
    ]);
    let (scripted, driver) =
        claude_with_idle_end(vec![Ok(first), Ok(answers("Again", "Hi again."))]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Hello");
    assert_eq!(store.live_background_tasks(&session, false), Ok(0));

    assert!(driver.idle_sweep_since(Instant::now() + twice_the_idle_end()));
    send(&store, &session, "Again");

    scripted.assert_followed();
    assert!(matches!(
        &conversations(&scripted)[..],
        [Conversation::New(_), Conversation::Resume(_)]
    ));
}

#[test]
fn bypass_permissions_leaves_claude_code_s_background_work_running_until_the_next_message() {
    let mut second = handshake();
    second.extend([message("Second"), success("Two.")]);
    let (scripted, driver) = claude(vec![Ok(runs_the_server()), Ok(second)]);
    let store = store(&driver);
    let session = claude_session(&store);
    send(&store, &session, "Start the server");
    store.allow_bypass_permissions(true);

    store
        .set_permission_mode(&session, PermissionMode::BypassPermissions)
        .expect("allowed");

    assert_eq!(
        running(&store.background_work(&session).expect("the session")),
        server_running()
    );
    send(&store, &session, "Second");
    scripted.assert_followed();
    let starts = scripted.starts.lock().expect("starts");
    assert_eq!(starts.len(), 2);
    assert!(starts[1].allow_bypass);
    assert!(
        store
            .background_work(&session)
            .expect("the session")
            .running
            .is_empty()
    );
}

#[test]
fn the_session_says_how_much_background_work_starting_claude_code_again_would_stop() {
    let (_, driver) = claude(vec![Ok(runs_the_server())]);
    let store = store(&driver);
    let session = claude_session(&store);
    assert_eq!(
        store.live_background_tasks("nope", false),
        Err(StoreError::UnknownSession)
    );
    assert_eq!(store.live_background_tasks(&session, false), Ok(0));
    send(&store, &session, "Start the server");

    assert_eq!(store.live_background_tasks(&session, false), Ok(1));
    // The next message carries on in the same Claude Code, until it needs another.
    assert_eq!(store.live_background_tasks(&session, true), Ok(0));
    store
        .set_model(&session, Some(Model::new("opus")))
        .expect("set");
    assert_eq!(store.live_background_tasks(&session, true), Ok(1));
    store.set_model(&session, None).expect("set");
    assert_eq!(store.live_background_tasks(&session, true), Ok(0));
    store.set_effort(&session, Some(Effort::Max)).expect("set");
    assert_eq!(store.live_background_tasks(&session, true), Ok(1));
    store.set_effort(&session, None).expect("set");
    store.allow_bypass_permissions(true);
    store
        .set_permission_mode(&session, PermissionMode::BypassPermissions)
        .expect("allowed");
    assert_eq!(store.live_background_tasks(&session, true), Ok(1));
}

#[test]
fn archiving_or_deleting_a_session_still_ends_its_background_work() {
    let (scripted, driver) = claude(vec![Ok(runs_the_server()), Ok(runs_the_server())]);
    let store = store(&driver);
    let archived = claude_session(&store);
    let deleted = claude_session(&store);
    send(&store, &archived, "Start the server");
    send(&store, &deleted, "Start the server");
    assert_eq!(driver.live_background_tasks(&archived, None), 1);
    assert_eq!(driver.live_background_tasks(&deleted, None), 1);

    store.set_archived(&archived, true).expect("archived");
    store.delete(&deleted).expect("deleted");

    scripted.assert_followed();
    assert_eq!(driver.live_background_tasks(&archived, None), 0);
    assert_eq!(driver.live_background_tasks(&deleted, None), 0);
    let work = store.background_work(&archived).expect("the session");
    assert!(work.running.is_empty(), "{work:#?}");
}

#[test]
fn a_conversation_that_could_not_be_saved_is_saved_when_claude_answers_again() {
    let folder = tempfile::tempdir().expect("a folder");
    let file = folder.path().join("sessions.db");
    let mut script = answers("First", "One.");
    script.extend([asks_for_context(), message("Second"), success("Two.")]);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let playground = playground::describe(Path::new(FOLDER));
    let agents = Agents {
        demo: Arc::new(DemoDriver::instant()),
        claude: driver.clone(),
    };
    let saved_conversation = |session: &str| -> Option<String> {
        rusqlite::Connection::open(&file)
            .expect("the file")
            .query_row(
                "SELECT conversation FROM sessions WHERE id = ?1",
                [session],
                |row| row.get(0),
            )
            .expect("the session")
    };
    let store = SessionStore::open(&file, &playground, &agents).store;
    let session = claude_session(&store);
    let refuse = rusqlite::Connection::open(&file).expect("the file");
    refuse
        .execute_batch(
            "CREATE TRIGGER refuse BEFORE UPDATE OF conversation ON sessions
             BEGIN SELECT RAISE(ABORT, 'the disk is full'); END;",
        )
        .expect("refusing");

    send(&store, &session, "First");
    assert_eq!(saved_conversation(&session), None);
    refuse
        .execute_batch("DROP TRIGGER refuse;")
        .expect("no longer refusing");
    send(&store, &session, "Second");

    scripted.assert_followed();
    assert!(saved_conversation(&session).is_some());
}

/// A driver that takes a reply for stalled after `silence` without a word from Claude Code.
fn stalls_after(
    scripts: Vec<Result<Vec<Step>, LaunchError>>,
    silence: Duration,
) -> (Arc<Scripted>, Arc<ClaudeDriver>) {
    claude_with(scripts, |driver| driver.with_stall_silence(silence))
}

#[test]
fn a_claude_code_that_goes_silent_in_the_middle_of_a_reply_fails_it() {
    let mut script = handshake();
    // Claude Code takes the message, then says nothing more, and does not end.
    script.push(message("Hello"));
    let (_scripted, driver) = stalls_after(vec![Ok(script)], Duration::from_millis(100));
    let store = store(&driver);
    let session = claude_session(&store);

    let events = send(&store, &session, "Hello");

    assert!(
        matches!(events.last(), Some(TurnEvent::Failed { .. })),
        "{events:?}"
    );
    assert_eq!(turn(&store, &session, 0).status, TurnStatus::Failed);
}

#[test]
fn a_tool_that_runs_for_a_long_time_without_a_word_does_not_fail_the_reply() {
    let mut script = handshake();
    script.extend([
        message("Run the tests"),
        assistant(
            "msg_1",
            &json!([{ "type": "tool_use", "id": "toolu_1", "name": "Bash", "input": { "command": "npm test" } }]),
        ),
    ]);
    let (scripted, driver) = stalls_after(vec![Ok(script)], Duration::from_millis(50));
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);
    let replying = {
        let (store, session) = (Arc::clone(&store), session.clone());
        std::thread::spawn(move || send(&store, &session, "Run the tests"))
    };

    // Long past the silence, the tool still runs, and so does the reply.
    std::thread::sleep(Duration::from_millis(400));
    assert_eq!(turn(&store, &session, 0).status, TurnStatus::Running);
    store.stop_turn(&session).expect("stopped");

    joined("the reply to end", replying, Duration::from_secs(10));
    drop(scripted);
}

#[test]
fn an_approval_that_waits_for_the_person_does_not_fail_the_reply() {
    let mut script = asks_to_run_the_tests();
    script.extend([
        Step::Expect(json!({
            "type": "control_response",
            "response": { "subtype": "success", "request_id": "r1" }
        })),
        tool_result("toolu_1", "12 passed", false),
        success("The tests passed."),
    ]);
    let (scripted, driver) = stalls_after(vec![Ok(script)], Duration::from_millis(50));
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);
    let replying = {
        let (store, session) = (Arc::clone(&store), session.clone());
        std::thread::spawn(move || send(&store, &session, "Run the tests"))
    };
    let waiting = until_waiting(&store, &session);

    // The person takes their time.
    std::thread::sleep(Duration::from_millis(400));
    store
        .answer(&session, &waiting, Answer::Allow)
        .expect("answered");

    joined("the reply to end", replying, Duration::from_secs(10));
    scripted.assert_followed();
    assert_eq!(turn(&store, &session, 0).status, TurnStatus::Done);
}

#[test]
fn a_frame_larger_than_the_ceiling_fails_the_reply_as_not_understood_and_ends_its_claude_code() {
    let mut script = handshake();
    script.extend([
        message("Hello"),
        stream(&json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "x".repeat(4096) } })),
        success("Hi."),
    ]);
    let (_scripted, driver) = claude_with(vec![Ok(script)], |driver| driver.with_frame_limit(1024));
    let store = store(&driver);
    let session = claude_session(&store);

    send(&store, &session, "Hello");

    let items = turn(&store, &session, 0).items;
    assert!(
        matches!(
            &items[..],
            [Item::Error { code: Some(ErrorCode::ClaudeNotUnderstood), message, .. }]
                if message.contains("larger than 1024 bytes")
        ),
        "{items:#?}"
    );
}

#[test]
fn a_reply_that_falls_too_far_behind_its_claude_code_fails_as_not_understood_and_ends_it() {
    let mut script = handshake();
    script.extend([
        message("Hello"),
        stream(&json!({ "type": "message_start", "message": { "id": "msg_1" } })),
        stream(&json!({ "type": "content_block_start", "index": 0, "content_block": { "type": "text", "text": "" } })),
    ]);
    script.extend((0..8).map(|_| text_delta("x")));
    script.push(success("Hi."));
    let (_scripted, driver) = claude_with(vec![Ok(script)], |driver| driver.with_frame_backlog(4));
    let store = store(&driver);
    let session = claude_session(&store);
    let turn_id = store.start_turn(&session, "Hello").expect("a turn");

    let mut held = false;
    store
        .stream_reply(&session, &turn_id, |event| {
            // The reply stops taking frames at its first part, as one that hangs would, while
            // Claude Code runs on ahead of it.
            if !held && matches!(event, TurnEvent::ItemAdded { .. }) {
                held = true;
                until_some("the reader to stop", Duration::from_secs(10), || {
                    driver.unreadable(&session)
                });
            }
            true
        })
        .expect("saved");

    let items = turn(&store, &session, 0).items;
    assert!(
        matches!(
            items.last(),
            Some(Item::Error { code: Some(ErrorCode::ClaudeNotUnderstood), message, .. })
                if message.contains("4 frames")
        ),
        "{items:#?}"
    );
}

/// Sends a message in another thread: the thread, which ends with the reply.
fn replying_to(
    store: &Arc<SessionStore>,
    session: &str,
    prompt: &str,
) -> std::thread::JoinHandle<Vec<TurnEvent>> {
    let (store, session, prompt) = (Arc::clone(store), session.to_owned(), prompt.to_owned());
    std::thread::spawn(move || send(&store, &session, &prompt))
}

#[test]
fn an_answer_that_cannot_reach_claude_code_leaves_the_request_waiting_to_be_answered_again() {
    let mut script = asks_to_run_the_tests();
    script.push(Step::CloseInput);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);
    let replying = replying_to(&store, &session, "Run the tests");
    let waiting = until_waiting(&store, &session);

    let answered = store.answer(&session, &waiting, Answer::Allow);

    assert!(
        matches!(answered, Err(StoreError::NotDelivered(_))),
        "{answered:?}"
    );
    assert!(matches!(
        approval_of(&turn(&store, &session, 0)),
        Item::Approval {
            state: ApprovalState::Waiting,
            ..
        }
    ));
    // It can be answered again, and nothing was taken from it meanwhile.
    let again = store.answer(&session, &waiting, Answer::Deny);
    assert!(
        matches!(again, Err(StoreError::NotDelivered(_))),
        "{again:?}"
    );
    store.stop_turn(&session).expect("stopped");
    joined("the reply to end", replying, Duration::from_secs(10));
    scripted.assert_followed();
    assert_eq!(turn(&store, &session, 0).status, TurnStatus::Stopped);
}

#[test]
fn answers_that_cannot_reach_claude_code_leave_the_questions_waiting() {
    let mut script = asks_two_questions();
    script.push(Step::CloseInput);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);
    let replying = replying_to(&store, &session, "Set it up");
    let waiting = until_questions(&store, &session);

    let answered = store.answer_questions(
        &session,
        &waiting,
        vec![answer("Which library should the app use?", "React")],
    );

    assert!(
        matches!(answered, Err(StoreError::NotDelivered(_))),
        "{answered:?}"
    );
    assert!(turn(&store, &session, 0).items.iter().any(|item| matches!(
        item,
        Item::Questions { id, state: QuestionState::Waiting, answers, .. } if *id == waiting && answers.is_empty()
    )));
    store.stop_turn(&session).expect("stopped");
    joined("the reply to end", replying, Duration::from_secs(10));
    scripted.assert_followed();
}

#[test]
fn an_answer_to_a_plan_that_cannot_reach_claude_code_leaves_the_plan_waiting_and_the_mode_as_it_was()
 {
    let mut script = asks_to_start_a_plan(&json!({ "plan": "1. Fix the path" }));
    script.push(Step::CloseInput);
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);
    store
        .set_permission_mode(&session, PermissionMode::Plan)
        .expect("Plan mode");
    let replying = replying_to(&store, &session, "Plan the fix");
    let waiting = until_plan(&store, &session);

    let answered = store.answer_plan(&session, &waiting, PlanAnswer::StartAcceptingEdits, None);

    assert!(
        matches!(answered, Err(StoreError::NotDelivered(_))),
        "{answered:?}"
    );
    assert!(turn(&store, &session, 0).items.iter().any(|item| matches!(
        item,
        Item::Plan { id, state: PlanState::Waiting, .. } if *id == waiting
    )));
    assert_eq!(
        store
            .session(&session)
            .expect("the session")
            .permission_mode,
        PermissionMode::Plan
    );
    store.stop_turn(&session).expect("stopped");
    joined("the reply to end", replying, Duration::from_secs(10));
    scripted.assert_followed();
}

#[test]
fn a_reply_that_ends_while_a_request_waits_needs_no_answer_to_it() {
    let mut script = asks_to_run_the_tests();
    script.push(success("I could not wait."));
    let (scripted, driver) = claude(vec![Ok(script)]);
    let store = Arc::new(store(&driver));
    let session = claude_session(&store);

    send(&store, &session, "Run the tests");

    scripted.assert_followed();
    let turn = turn(&store, &session, 0);
    assert_eq!(turn.status, TurnStatus::Done);
    assert!(matches!(
        approval_of(&turn),
        Item::Approval {
            state: ApprovalState::Cancelled,
            ..
        }
    ));
}
