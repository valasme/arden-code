//! Rewinding a Claude session (ADR 0071) with a real process: the workspace's stand-in for Claude
//! Code, found on a `PATH` of its own and started through the supervisor, as the app starts the
//! person's `claude`. The stand-in keeps file checkpoints, rewinds files and resumes at an entry
//! as Claude Code 2.1.332 did in the research.

#![cfg(any(windows, target_os = "linux"))]

use std::path::Path;
use std::sync::Arc;

use arden_agents::claude::driver::ClaudeDriver;
use arden_agents::claude::launch::ProgramLauncher;
use arden_agents::demo::DemoDriver;
use arden_agents::driver::Agents;
use arden_agents::model::{AgentKind, Item, ToolStatus, Turn, TurnStatus};
use arden_agents::playground;
use arden_agents::rewind::{FilesRefusal, FilesRewind, RewindScope};
use arden_agents::store::{SessionStore, StoreError};
use arden_process::supervisor::Supervisor;
use serde_json::{Value, json};

mod common;
use common::{claude_on_path, write_settings};

/// A project with a Claude session whose Claude Code is the stand-in, which logs how it is started.
struct Rig {
    project: tempfile::TempDir,
    bin: tempfile::TempDir,
    _logs: tempfile::TempDir,
    store: Arc<SessionStore>,
    session: String,
}

impl Rig {
    fn new() -> Self {
        Self::with(&json!({}))
    }

    fn with(settings: &Value) -> Self {
        let project = tempfile::tempdir().expect("a folder");
        let mut settings = settings.clone();
        settings["log"] = json!(project.path().join("stand-in.log"));
        let bin = claude_on_path(&settings);
        let logs = tempfile::tempdir().expect("a folder");
        let supervisor = Arc::new(Supervisor::new(logs.path()).expect("a supervisor"));
        let launcher =
            ProgramLauncher::with_search_path(supervisor, bin.path().as_os_str().to_owned());
        let store = Arc::new(SessionStore::new(
            vec![playground::describe(project.path())],
            Agents {
                demo: Arc::new(DemoDriver::instant()),
                claude: Arc::new(ClaudeDriver::new(Arc::new(launcher))),
            },
        ));
        let session = store
            .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
            .expect("a session")
            .id;
        Self {
            project,
            bin,
            _logs: logs,
            store,
            session,
        }
    }

    /// Sends a message and waits for the reply. Answers the turn as it ended.
    fn send(&self, prompt: &str) -> Turn {
        self.send_in(&self.session, prompt)
    }

    /// Sends a message in another session of the rig, and waits for the reply.
    fn send_in(&self, session: &str, prompt: &str) -> Turn {
        let ended = self.reply_in(session, prompt);
        assert_eq!(ended.status, TurnStatus::Done, "{:#?}", ended.items);
        ended
    }

    /// Sends a message in a session and answers the turn as it ended, however it ended.
    fn reply_in(&self, session: &str, prompt: &str) -> Turn {
        let turn = self.store.start_turn(session, prompt).expect("a turn");
        self.store
            .stream_reply(session, &turn, |_| true)
            .expect("saved");
        self.store
            .session(session)
            .expect("the session")
            .turns
            .into_iter()
            .find(|kept| kept.id == turn.id)
            .expect("the turn")
    }

    fn turn_ids(&self) -> Vec<String> {
        self.store
            .session(&self.session)
            .expect("the session")
            .turns
            .into_iter()
            .map(|turn| turn.id)
            .collect()
    }

    /// Ends the session's Claude Code, as archiving does, so the next message starts another.
    fn end_claude_code(&self) {
        self.end_claude_code_of(&self.session);
    }

    /// Ends a session's Claude Code: the next message starts another, which reads the conversation
    /// as the stand-in kept it between starts.
    fn end_claude_code_of(&self, session: &str) {
        self.store.set_archived(session, true).expect("archived");
        self.store.set_archived(session, false).expect("unarchived");
    }

    /// What the stand-in keeps of each conversation between starts, by file name.
    fn kept_conversations(&self) -> std::collections::BTreeMap<String, Vec<u8>> {
        std::fs::read_dir(self.bin.path().join("conversations"))
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| {
                (
                    entry.file_name().to_string_lossy().into_owned(),
                    std::fs::read(entry.path()).expect("a kept conversation"),
                )
            })
            .collect()
    }

    fn file(&self, name: &str) -> Option<String> {
        std::fs::read_to_string(self.project.path().join(name)).ok()
    }

    /// The arguments of each Claude Code started for a conversation, in order.
    fn starts(&self) -> Vec<Vec<String>> {
        std::fs::read_to_string(self.project.path().join("stand-in.log"))
            .expect("the stand-in's log")
            .lines()
            .filter_map(|line| line.strip_prefix("start "))
            .filter_map(|start| serde_json::from_str::<Value>(start).ok())
            .map(|start| {
                start["args"]
                    .as_array()
                    .expect("arguments")
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect::<Vec<_>>()
            })
            .filter(|args| args.iter().any(|arg| arg == "-p"))
            .collect()
    }
}

/// The value after `flag`, if it was passed.
fn value_of<'a>(args: &'a [String], flag: &str) -> Option<&'a str> {
    let at = args.iter().position(|arg| arg == flag)?;
    args.get(at + 1).map(String::as_str)
}

/// What Claude said last in a turn.
fn said(turn: &Turn) -> &str {
    turn.items
        .iter()
        .rev()
        .find_map(|item| match item {
            Item::Text { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .unwrap_or_default()
}

#[test]
fn a_dry_run_lists_the_files_claude_edited_since_the_message_and_changes_nothing() {
    let rig = Rig::new();
    let first = rig.send("Write notes.txt with one");
    let second = rig.send("Write notes.txt with two");
    let third = rig.send("Hello");

    let from_second = rig
        .store
        .preview_rewind(&rig.session, &second.id)
        .expect("a preview");
    let from_first = rig
        .store
        .preview_rewind(&rig.session, &first.id)
        .expect("a preview");

    assert_eq!(from_second.turn_ids, vec![second.id, third.id]);
    assert_eq!(from_second.turns_refusal, None);
    assert_eq!(
        from_second.files,
        FilesRewind::Rewindable {
            files: vec!["notes.txt".into()],
            insertions: 1,
            deletions: 1,
        },
        "relative to the project"
    );
    assert_eq!(
        from_first.files,
        FilesRewind::Rewindable {
            files: vec!["notes.txt".into()],
            insertions: 0,
            deletions: 1,
        },
        "a file Claude created goes"
    );
    assert_eq!(rig.file("notes.txt").as_deref(), Some("two"));
    assert_eq!(rig.turn_ids().len(), 3);
    assert_eq!(rig.starts().len(), 1, "the running Claude Code answered");
}

#[test]
fn rewinding_turns_and_files_restores_the_files_and_resumes_at_the_kept_turn_s_last_entry() {
    let rig = Rig::new();
    let first = rig.send("Write notes.txt with one");
    let second = rig.send("Write notes.txt with two");
    rig.send("Hello");

    let rewound = rig
        .store
        .rewind(&rig.session, &second.id, RewindScope::TurnsAndFiles)
        .expect("rewound");

    assert_eq!(rewound.prompt, "Write notes.txt with two");
    assert_eq!(rig.file("notes.txt").as_deref(), Some("one"));
    assert_eq!(rig.turn_ids(), vec![first.id.clone()]);
    let after = rig.send("List my messages");
    assert_eq!(
        said(&after),
        "Your messages: Write notes.txt with one | List my messages",
        "Claude Code's conversation left the dropped turns behind"
    );
    let starts = rig.starts();
    let resumed = starts.last().expect("a new Claude Code");
    let conversation = value_of(&starts[0], "--session-id").expect("the conversation");
    assert_eq!(value_of(resumed, "--resume"), Some(conversation));
    assert_eq!(
        value_of(resumed, "--resume-session-at"),
        first.rewind.last_entry.as_deref(),
        "the kept turn's last assistant entry"
    );

    rig.end_claude_code();
    let later = rig.send("List my messages");

    let starts = rig.starts();
    let plain = starts.last().expect("another Claude Code");
    assert_eq!(value_of(plain, "--resume"), Some(conversation));
    assert!(
        !plain.contains(&"--resume-session-at".to_owned()),
        "once Claude answered there, the conversation carries on from its end: {plain:?}"
    );
    assert_eq!(
        said(&later),
        "Your messages: Write notes.txt with one | List my messages | List my messages"
    );
}

#[test]
fn rewinding_to_the_first_message_removes_a_file_claude_created_and_starts_a_new_agent_conversation()
 {
    let rig = Rig::new();
    let first = rig.send("Write notes.txt with one");
    rig.send("Hello");

    rig.store
        .rewind(&rig.session, &first.id, RewindScope::TurnsAndFiles)
        .expect("rewound");
    let after = rig.send("List my messages");

    assert_eq!(rig.file("notes.txt"), None);
    assert_eq!(said(&after), "Your messages: List my messages");
    let starts = rig.starts();
    let (before, now) = (&starts[0], starts.last().expect("a new Claude Code"));
    assert!(now.contains(&"--session-id".to_owned()), "{now:?}");
    assert_ne!(
        value_of(now, "--session-id"),
        value_of(before, "--session-id")
    );
}

#[test]
fn rewinding_only_the_files_keeps_the_turns_and_the_conversation() {
    let rig = Rig::new();
    let first = rig.send("Write notes.txt with one");
    let second = rig.send("Write notes.txt with two");

    rig.store
        .rewind(&rig.session, &second.id, RewindScope::FilesOnly)
        .expect("rewound");
    let after = rig.send("List my messages");

    assert_eq!(rig.file("notes.txt").as_deref(), Some("one"));
    assert_eq!(rig.turn_ids()[..2], [first.id, second.id]);
    assert_eq!(
        said(&after),
        "Your messages: Write notes.txt with one | Write notes.txt with two | List my messages"
    );
    assert_eq!(rig.starts().len(), 1, "the same Claude Code carried on");
}

#[test]
fn rewinding_only_the_turns_leaves_the_files() {
    let rig = Rig::new();
    rig.send("Write notes.txt with one");
    let second = rig.send("Write notes.txt with two");

    rig.store
        .rewind(&rig.session, &second.id, RewindScope::TurnsOnly)
        .expect("rewound");

    assert_eq!(rig.file("notes.txt").as_deref(), Some("two"));
    assert_eq!(rig.turn_ids().len(), 1);
}

#[test]
fn files_cannot_be_rewound_while_claude_code_s_own_settings_turn_its_checkpoints_off() {
    let rig = Rig::with(&json!({ "fileCheckpointing": false }));
    rig.send("Write notes.txt with one");
    let second = rig.send("Write notes.txt with two");

    let preview = rig
        .store
        .preview_rewind(&rig.session, &second.id)
        .expect("a preview");

    assert_eq!(
        preview.files,
        FilesRewind::NotRewindable {
            refusal: FilesRefusal::CheckpointsOff
        }
    );
    assert_eq!(
        preview.turns_refusal, None,
        "the turns can still be rewound"
    );
}

#[test]
fn a_message_sent_while_checkpoints_were_off_has_none_and_its_files_are_not_rewound() {
    let rig = Rig::with(&json!({ "fileCheckpointing": false }));
    rig.send("Write notes.txt with one");
    let second = rig.send("Write notes.txt with two");
    write_settings(
        rig.bin.path(),
        &json!({ "log": rig.project.path().join("stand-in.log") }),
    );
    rig.end_claude_code();

    let preview = rig
        .store
        .preview_rewind(&rig.session, &second.id)
        .expect("a preview");
    let refused = rig
        .store
        .rewind(&rig.session, &second.id, RewindScope::TurnsAndFiles);

    assert_eq!(
        preview.files,
        FilesRewind::NotRewindable {
            refusal: FilesRefusal::NoCheckpoint
        }
    );
    assert_eq!(
        refused,
        Err(StoreError::FilesNotRewound(FilesRefusal::NoCheckpoint))
    );
    assert_eq!(rig.turn_ids().len(), 2, "the turns stay");
    assert_eq!(rig.file("notes.txt").as_deref(), Some("two"));
    let restarted = rig.starts();
    assert!(
        value_of(restarted.last().expect("a Claude Code"), "--resume").is_some(),
        "a Claude Code was started for the dry run, carrying on the conversation"
    );
}

#[test]
fn a_session_is_not_rewound_while_claude_is_replying_nor_while_it_is_archived() {
    let rig = Rig::new();
    let first = rig.send("Write notes.txt with one");
    let turn = rig
        .store
        .start_turn(&rig.session, "Write slowly")
        .expect("a turn");
    let replying = {
        let (store, session) = (Arc::clone(&rig.store), rig.session.clone());
        std::thread::spawn(move || store.stream_reply(&session, &turn, |_| true))
    };

    let while_replying = [
        rig.store.preview_rewind(&rig.session, &first.id).err(),
        rig.store
            .rewind(&rig.session, &first.id, RewindScope::TurnsAndFiles)
            .err(),
    ];
    rig.store.stop_turn(&rig.session).expect("stopped");
    replying.join().expect("the reply ends").expect("saved");
    rig.store
        .set_archived(&rig.session, true)
        .expect("archived");
    let while_archived = rig
        .store
        .rewind(&rig.session, &first.id, RewindScope::FilesOnly);

    assert_eq!(
        while_replying,
        [Some(StoreError::TurnRunning), Some(StoreError::TurnRunning)]
    );
    assert_eq!(while_archived, Err(StoreError::Archived));
    assert_eq!(rig.file("notes.txt").as_deref(), Some("one"));
    assert_eq!(rig.turn_ids().len(), 2);
}

#[test]
fn a_side_question_leaves_the_session_s_own_conversation_as_it_was() {
    let rig = Rig::new();
    rig.send("Hello");

    let mut answered = false;
    rig.store
        .ask_side_question(&rig.session, "Which word?", &[], |event| {
            answered |= matches!(event, arden_agents::driver::SideAnswerEvent::Finished);
            true
        })
        .expect("asked");
    assert!(answered, "the side question was answered");
    rig.end_claude_code();

    assert_eq!(
        said(&rig.send("List my messages")),
        "Your messages: Hello | List my messages"
    );
}

#[test]
fn a_copy_carries_on_in_a_conversation_of_its_own_and_the_original_s_is_left_as_it_was() {
    let rig = Rig::new();
    rig.send("Hello");
    let copy = rig
        .store
        .copy_session(&rig.session, Some("The copy"))
        .expect("copied")
        .id;

    rig.end_claude_code();
    let before = rig.kept_conversations();
    assert_eq!(before.len(), 1, "the original's conversation is kept");

    assert_eq!(
        said(&rig.send_in(&copy, "List my messages")),
        "Your messages: Hello | List my messages"
    );
    rig.end_claude_code_of(&copy);
    let after = rig.kept_conversations();
    for (file, kept) in &before {
        assert_eq!(after.get(file), Some(kept), "{file} is left byte for byte");
    }
    assert_eq!(after.len(), 2, "the copy keeps a conversation of its own");
    assert_eq!(
        said(&rig.send_in(&copy, "List my messages")),
        "Your messages: Hello | List my messages | List my messages"
    );
    assert_eq!(
        said(&rig.send("List my messages")),
        "Your messages: Hello | List my messages"
    );
}

#[test]
fn two_sessions_that_answer_at_once_each_keep_their_own_conversation() {
    let rig = Rig::new();
    let other = rig
        .store
        .create_session(playground::PLAYGROUND_ID, AgentKind::Claude.into())
        .expect("a session")
        .id;

    std::thread::scope(|scope| {
        for (session, word) in [(rig.session.as_str(), "one"), (other.as_str(), "two")] {
            let rig = &rig;
            scope.spawn(move || {
                for round in 0..5 {
                    rig.send_in(session, &format!("{word} {round}"));
                }
            });
        }
    });
    rig.end_claude_code();
    rig.end_claude_code_of(&other);

    assert_eq!(
        said(&rig.send("List my messages")),
        "Your messages: one 0 | one 1 | one 2 | one 3 | one 4 | List my messages"
    );
    assert_eq!(
        said(&rig.send_in(&other, "List my messages")),
        "Your messages: two 0 | two 1 | two 2 | two 3 | two 4 | List my messages"
    );
}

#[test]
fn a_file_claude_could_not_write_is_a_failed_tool_and_no_success() {
    let rig = Rig::new();
    // A folder where the file would go: writing it fails.
    std::fs::create_dir(rig.project.path().join("notes.txt")).expect("a folder");

    let turn = rig.reply_in(&rig.session, "Write notes.txt with one");

    let failed = turn.items.iter().any(|item| {
        matches!(
            item,
            Item::ToolCall {
                status: ToolStatus::Failed,
                ..
            }
        )
    });
    assert!(failed, "the write is a failed tool: {:#?}", turn.items);
    assert!(
        !said(&turn).starts_with("Wrote"),
        "it does not say it wrote the file: {:#?}",
        turn.items
    );
}

#[test]
fn a_rewind_whose_file_cannot_be_put_back_fails_and_says_so() {
    let rig = Rig::new();
    let file = rig.project.path().join("notes.txt");
    std::fs::write(&file, "before").expect("the file as it was");
    let first = rig.send("Write notes.txt with one");
    // The file Claude rewrote is now a folder, which a rewind cannot write the file back over.
    std::fs::remove_file(&file).expect("removed");
    std::fs::create_dir(&file).expect("a folder");
    std::fs::write(file.join("inside.txt"), "kept").expect("a file inside");

    let rewound = rig
        .store
        .rewind(&rig.session, &first.id, RewindScope::FilesOnly);

    assert!(rewound.is_err(), "the rewind fails: {rewound:?}");
    assert!(file.join("inside.txt").exists());
}

/// Keeps a file from being removed until the guard goes. On Windows the file is held open without
/// sharing its deletion (`remove_file` there ignores a read-only file's attribute); elsewhere it is
/// in a folder made read-only. Letting go never fails the test, which may be failing already.
struct Undeletable {
    #[cfg(windows)]
    _held: std::fs::File,
    #[cfg(not(windows))]
    folder: std::path::PathBuf,
}

impl Undeletable {
    #[cfg(windows)]
    fn new(file: &Path) -> Self {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_SHARE_READ | FILE_SHARE_WRITE: others may read and write it, but not delete it.
        let held = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0x1 | 0x2)
            .open(file)
            .expect("the file, held open");
        Self { _held: held }
    }

    #[cfg(not(windows))]
    fn new(file: &Path) -> Self {
        use std::os::unix::fs::PermissionsExt;
        let folder = file.parent().expect("its folder").to_owned();
        std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o555))
            .expect("its folder made read-only");
        Self { folder }
    }
}

#[cfg(not(windows))]
impl Drop for Undeletable {
    fn drop(&mut self) {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&self.folder, std::fs::Permissions::from_mode(0o755));
    }
}

#[test]
fn a_rewind_that_cannot_remove_a_file_claude_created_fails_and_says_so() {
    let rig = Rig::new();
    let file = rig.project.path().join("new.txt");
    let first = rig.send("Write new.txt with one");
    let _kept = Undeletable::new(&file);

    let rewound = rig
        .store
        .rewind(&rig.session, &first.id, RewindScope::FilesOnly);

    assert!(rewound.is_err(), "the rewind fails: {rewound:?}");
    assert_eq!(rig.file("new.txt").as_deref(), Some("one"));
}
