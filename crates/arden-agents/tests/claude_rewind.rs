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
use arden_agents::model::{AgentKind, Item, Turn, TurnStatus};
use arden_agents::playground;
use arden_agents::rewind::{FilesRefusal, FilesRewind, RewindScope};
use arden_agents::store::{SessionStore, StoreError};
use arden_process::supervisor::Supervisor;
use serde_json::{Value, json};

/// A folder that holds the stand-in as `claude` (`claude.exe` on Windows), with its settings beside
/// it.
fn claude_on_path(settings: &Value) -> tempfile::TempDir {
    let bin = tempfile::tempdir().expect("a folder");
    std::fs::copy(
        env!("CARGO_BIN_EXE_claude-stand-in"),
        bin.path()
            .join(format!("claude{}", std::env::consts::EXE_SUFFIX)),
    )
    .expect("the stand-in");
    write_settings(bin.path(), settings);
    bin
}

fn write_settings(bin: &Path, settings: &Value) {
    std::fs::write(bin.join("stand-in.json"), settings.to_string()).expect("its settings");
}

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
        let turn = self
            .store
            .start_turn(&self.session, prompt)
            .expect("a turn");
        self.store
            .stream_reply(&self.session, &turn, |_| true)
            .expect("saved");
        let ended = self
            .store
            .session(&self.session)
            .expect("the session")
            .turns
            .into_iter()
            .find(|kept| kept.id == turn.id)
            .expect("the turn");
        assert_eq!(ended.status, TurnStatus::Done, "{:#?}", ended.items);
        ended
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
        self.store
            .set_archived(&self.session, true)
            .expect("archived");
        self.store
            .set_archived(&self.session, false)
            .expect("unarchived");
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
