//! Rewinding a session through the store (ADR 0071), with a Claude that answers at once.

use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

use super::*;
use crate::demo::DemoDriver;
use crate::driver::{AgentDriver, Agents, FilesRewindRequest, Flow, ReplyRequest};
use crate::model::{AgentKind, RewindIds, TurnEvent};
use crate::playground;
use crate::store::{SessionStore, StoreError};

/// Where Claude was asked to carry on: the session's agent conversation, and the entry to resume
/// it at.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Started {
    conversation: Option<String>,
    resume_at: Option<String>,
}

/// What Claude was asked of the files.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Asked {
    message_id: String,
    dry_run: bool,
    started: Started,
}

/// A Claude that answers each message at once, with the ids a rewind needs as Claude Code gives
/// them (`<message>-message`, `<message>-entry`), and rewinds the files as the test says. A message
/// that says "no entry" gets no assistant entry, one that says "unreplayed" no ids at all, and one
/// that says "reset" moves to a new agent conversation.
struct Claude {
    replies: Mutex<Vec<Started>>,
    asked: Mutex<Vec<Asked>>,
    ended: Mutex<Vec<String>>,
    files: Mutex<FilesRewind>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().expect("not poisoned")
}

impl Claude {
    fn replies(&self) -> Vec<Started> {
        lock(&self.replies).clone()
    }

    fn asked(&self) -> Vec<Asked> {
        lock(&self.asked).clone()
    }

    fn ended(&self) -> Vec<String> {
        lock(&self.ended).clone()
    }

    fn answers_files_with(&self, files: FilesRewind) {
        *lock(&self.files) = files;
    }
}

fn started(conversation: Option<&str>, resume_at: Option<&str>) -> Started {
    Started {
        conversation: conversation.map(str::to_owned),
        resume_at: resume_at.map(str::to_owned),
    }
}

impl AgentDriver for Claude {
    fn reply(&self, request: ReplyRequest<'_>, emit: &mut dyn FnMut(TurnEvent) -> Flow) {
        lock(&self.replies).push(started(request.conversation, request.resume_at));
        let turn_id = request.turn_id.to_owned();
        let prompt = request.prompt;
        let mut conversation = "conversation-1";
        if prompt.contains("reset") {
            conversation = "conversation-2";
            emit(TurnEvent::ItemAdded {
                turn_id: turn_id.clone(),
                item: Item::Status {
                    id: format!("{turn_id}-new-conversation"),
                    kind: StatusKind::NewConversation,
                },
            });
        }
        if !prompt.contains("unreplayed") {
            emit(TurnEvent::Rewindable {
                turn_id: turn_id.clone(),
                ids: RewindIds {
                    message: Some(format!("{prompt}-message")),
                    last_entry: (!prompt.contains("no entry")).then(|| format!("{prompt}-entry")),
                },
            });
        }
        (request.remember)(conversation);
        emit(TurnEvent::Finished { turn_id });
    }

    fn end(&self, session_id: &str) {
        lock(&self.ended).push(session_id.to_owned());
    }

    fn rewind_files(&self, request: FilesRewindRequest<'_>) -> FilesRewind {
        lock(&self.asked).push(Asked {
            message_id: request.message_id.to_owned(),
            dry_run: request.dry_run,
            started: started(request.conversation, request.resume_at),
        });
        lock(&self.files).clone()
    }
}

fn rewindable(files: &[&str]) -> FilesRewind {
    FilesRewind::Rewindable {
        files: files.iter().map(|file| (*file).to_owned()).collect(),
        insertions: 1,
        deletions: 2,
    }
}

fn claude() -> Arc<Claude> {
    Arc::new(Claude {
        replies: Mutex::default(),
        asked: Mutex::default(),
        ended: Mutex::default(),
        files: Mutex::new(rewindable(&[])),
    })
}

fn agents(claude: &Arc<Claude>) -> Agents {
    Agents {
        demo: Arc::new(DemoDriver::instant()),
        claude: Arc::clone(claude) as Arc<dyn AgentDriver>,
    }
}

/// A store kept in memory, whose Claude sessions `claude` answers.
fn store(claude: &Arc<Claude>) -> SessionStore {
    SessionStore::new(
        vec![playground::describe(Path::new(r"C:\Playground"))],
        agents(claude),
    )
}

/// A store kept in `file`, whose Claude sessions `claude` answers.
fn store_in(file: &Path, claude: &Arc<Claude>) -> SessionStore {
    let opened = SessionStore::open(
        file,
        &playground::describe(Path::new(r"C:\Playground")),
        &agents(claude),
    );
    assert!(opened.problem.is_none(), "{:?}", opened.problem);
    opened.store
}

fn session_of(store: &SessionStore, agent: AgentKind) -> String {
    store
        .create_session(playground::PLAYGROUND_ID, agent.into())
        .expect("a session")
        .id
}

/// Sends a message and has it answered. Answers its turn's id.
fn reply_to(store: &SessionStore, session: &str, prompt: &str) -> String {
    let turn = store.start_turn(session, prompt).expect("a turn");
    store.stream_reply(session, &turn, |_| true).expect("saved");
    turn.id
}

fn turn_ids(store: &SessionStore, session: &str) -> Vec<String> {
    store
        .session(session)
        .expect("the session")
        .turns
        .into_iter()
        .map(|turn| turn.id)
        .collect()
}

/// A Claude session with three answered turns: "First", "Second" and "Third".
fn three_turns(store: &SessionStore) -> (String, [String; 3]) {
    let session = session_of(store, AgentKind::Claude);
    let turns = ["First", "Second", "Third"].map(|prompt| reply_to(store, &session, prompt));
    (session, turns)
}

#[test]
fn a_preview_lists_the_turns_that_go_and_what_claude_code_s_dry_run_says_of_the_files() {
    let claude = claude();
    let store = store(&claude);
    let (session, [first, second, third]) = three_turns(&store);
    claude.answers_files_with(rewindable(&["notes.txt"]));

    let preview = store.preview_rewind(&session, &second).expect("a preview");

    assert_eq!(
        preview,
        RewindPreview {
            turn_ids: vec![second.clone(), third.clone()],
            turns_refusal: None,
            files: rewindable(&["notes.txt"]),
        }
    );
    assert_eq!(
        claude.asked(),
        vec![Asked {
            message_id: "Second-message".into(),
            dry_run: true,
            started: started(Some("conversation-1"), None),
        }]
    );
    assert_eq!(
        turn_ids(&store, &session),
        vec![first, second, third],
        "a preview changes nothing"
    );
    assert_eq!(claude.ended(), Vec::<String>::new());
}

#[test]
fn rewinding_the_turns_drops_the_message_s_turn_and_every_later_one_and_resumes_at_the_kept_turn_s_last_entry()
 {
    let claude = claude();
    let store = store(&claude);
    let (session, [first, second, _]) = three_turns(&store);

    let rewound = store
        .rewind(&session, &second, RewindScope::TurnsOnly)
        .expect("rewound");

    assert_eq!(rewound.prompt, "Second", "the message comes back");
    assert_eq!(turn_ids(&store, &session), vec![first]);
    assert_eq!(
        claude.ended(),
        vec![session.clone()],
        "its Claude Code ends"
    );
    assert_eq!(claude.asked(), Vec::new(), "the files stay as they are");
    reply_to(&store, &session, "Again");
    reply_to(&store, &session, "And again");
    assert_eq!(
        claude.replies()[3..],
        [
            started(Some("conversation-1"), Some("First-entry")),
            started(Some("conversation-1"), None),
        ],
        "once Claude has answered from there, it carries on as before"
    );
}

#[test]
fn rewinding_to_the_first_message_starts_a_new_agent_conversation() {
    let claude = claude();
    let store = store(&claude);
    let (session, [first, ..]) = three_turns(&store);

    store
        .rewind(&session, &first, RewindScope::TurnsOnly)
        .expect("rewound");
    reply_to(&store, &session, "Again");

    assert_eq!(turn_ids(&store, &session).len(), 1);
    assert_eq!(claude.replies()[3], started(None, None));
}

#[test]
fn rewinding_turns_and_files_rewinds_the_files_then_drops_the_turns_and_the_file_keeps_it() {
    let folder = tempfile::tempdir().expect("a temporary folder");
    let file = folder.path().join("sessions.db");
    let claude = claude();
    let (session, first) = {
        let store = store_in(&file, &claude);
        let (session, [first, second, _]) = three_turns(&store);

        store
            .rewind(&session, &second, RewindScope::TurnsAndFiles)
            .expect("rewound");

        assert_eq!(
            claude.asked(),
            vec![Asked {
                message_id: "Second-message".into(),
                dry_run: false,
                started: started(Some("conversation-1"), None),
            }]
        );
        (session, first)
    };

    let store = store_in(&file, &claude);
    assert_eq!(turn_ids(&store, &session), vec![first]);
    reply_to(&store, &session, "Again");
    assert_eq!(
        claude.replies().last(),
        Some(&started(Some("conversation-1"), Some("First-entry"))),
        "the next Claude Code resumes at the kept turn, after a restart too"
    );
}

#[test]
fn when_claude_code_cannot_rewind_the_files_the_turns_stay() {
    let claude = claude();
    let store = store(&claude);
    let (session, [_, second, _]) = three_turns(&store);
    claude.answers_files_with(FilesRewind::NotRewindable {
        refusal: FilesRefusal::NoCheckpoint,
    });

    let refused = store.rewind(&session, &second, RewindScope::TurnsAndFiles);

    assert_eq!(
        refused,
        Err(StoreError::FilesNotRewound(FilesRefusal::NoCheckpoint))
    );
    assert_eq!(turn_ids(&store, &session).len(), 3);
    assert_eq!(claude.ended(), Vec::<String>::new());
}

#[test]
fn when_the_files_went_back_but_the_turns_cannot_be_saved_it_says_so_and_the_session_is_free() {
    let folder = tempfile::tempdir().expect("a temporary folder");
    let file = folder.path().join("sessions.db");
    let claude = claude();
    let store = store_in(&file, &claude);
    let (session, [_, second, _]) = three_turns(&store);
    // Stands in for a file that cannot be written: the cut is refused.
    rusqlite::Connection::open(&file)
        .expect("the file")
        .execute_batch(
            "CREATE TRIGGER refuse_the_cut BEFORE DELETE ON turns
             BEGIN SELECT RAISE(ABORT, 'the disk is full'); END;",
        )
        .expect("the trigger");

    let refused = store.rewind(&session, &second, RewindScope::TurnsAndFiles);

    assert!(
        matches!(&refused, Err(StoreError::TurnsNotRewound(reason)) if reason.contains("the disk is full")),
        "{refused:?}"
    );
    assert_eq!(claude.asked().len(), 1, "the files were rewound");
    assert_eq!(turn_ids(&store, &session).len(), 3);
    assert!(
        store.preview_rewind(&session, &second).is_ok(),
        "the session is not left marked as rewinding"
    );
}

#[test]
fn rewinding_only_the_files_keeps_the_turns_and_claude_code_running() {
    let claude = claude();
    let store = store(&claude);
    let (session, [_, second, _]) = three_turns(&store);

    let rewound = store
        .rewind(&session, &second, RewindScope::FilesOnly)
        .expect("rewound");

    assert_eq!(rewound.prompt, "Second");
    assert_eq!(turn_ids(&store, &session).len(), 3);
    assert_eq!(claude.ended(), Vec::<String>::new());
    assert_eq!(
        claude
            .asked()
            .iter()
            .map(|asked| asked.dry_run)
            .collect::<Vec<_>>(),
        vec![false]
    );
    reply_to(&store, &session, "Again");
    assert_eq!(
        claude.replies().last(),
        Some(&started(Some("conversation-1"), None))
    );
}

#[test]
fn after_a_turn_with_no_last_entry_only_the_files_can_be_rewound() {
    let claude = claude();
    let store = store(&claude);
    let session = session_of(&store, AgentKind::Claude);
    reply_to(&store, &session, "Stopped with no entry");
    let second = reply_to(&store, &session, "Second");

    let preview = store.preview_rewind(&session, &second).expect("a preview");

    assert_eq!(preview.turns_refusal, Some(TurnsRefusal::NoResumePoint));
    for scope in [RewindScope::TurnsOnly, RewindScope::TurnsAndFiles] {
        assert!(
            matches!(
                store.rewind(&session, &second, scope),
                Err(StoreError::NotRewindable(_))
            ),
            "{scope:?}"
        );
    }
    assert_eq!(claude.asked().len(), 1, "only the preview's dry run");
    store
        .rewind(&session, &second, RewindScope::FilesOnly)
        .expect("the files are rewound");
    assert_eq!(turn_ids(&store, &session).len(), 2);
}

#[test]
fn turns_from_before_claude_moved_to_another_agent_conversation_cannot_be_gone_back_to() {
    let claude = claude();
    let store = store(&claude);
    let session = session_of(&store, AgentKind::Claude);
    reply_to(&store, &session, "First");
    let second = reply_to(&store, &session, "Second, after a reset");
    let third = reply_to(&store, &session, "Third");

    let before = store.preview_rewind(&session, &second).expect("a preview");
    let after = store.preview_rewind(&session, &third).expect("a preview");

    assert_eq!(
        before.turns_refusal,
        Some(TurnsRefusal::ConversationChanged)
    );
    assert_eq!(after.turns_refusal, None);
}

#[test]
fn a_session_is_not_rewound_while_a_reply_runs_while_it_is_archived_or_when_it_is_not_claude_s() {
    let claude = claude();
    let store = store(&claude);
    let (replying, [first, ..]) = three_turns(&store);
    store
        .start_turn(&replying, "Still running")
        .expect("a turn");
    let (archived, [archived_first, ..]) = three_turns(&store);
    store.set_archived(&archived, true).expect("archived");
    let demo = session_of(&store, AgentKind::Demo);
    let demo_turn = reply_to(&store, &demo, "Hello");

    assert_eq!(
        store.preview_rewind(&replying, &first),
        Err(StoreError::TurnRunning)
    );
    assert_eq!(
        store.rewind(&replying, &first, RewindScope::FilesOnly),
        Err(StoreError::TurnRunning)
    );
    assert_eq!(
        store.preview_rewind(&archived, &archived_first),
        Err(StoreError::Archived)
    );
    assert_eq!(
        store.rewind(&archived, &archived_first, RewindScope::TurnsOnly),
        Err(StoreError::Archived)
    );
    assert!(matches!(
        store.preview_rewind(&demo, &demo_turn),
        Err(StoreError::NotRewindable(_))
    ));
    assert_eq!(claude.asked(), Vec::new());
}

#[test]
fn only_a_turn_the_session_still_holds_and_that_kept_its_message_s_id_can_be_rewound_to() {
    let claude = claude();
    let store = store(&claude);
    let (session, [_, second, third]) = three_turns(&store);
    let unreplayed = reply_to(&store, &session, "An unreplayed message");
    let not_rewindable = |turn: &str| {
        matches!(
            store.preview_rewind(&session, turn),
            Err(StoreError::NotRewindable(_))
        )
    };

    assert!(not_rewindable("turn-unknown"));
    assert!(not_rewindable(&unreplayed));
    store
        .rewind(&session, &second, RewindScope::TurnsOnly)
        .expect("rewound");
    assert!(
        not_rewindable(&third),
        "a dropped turn's checkpoint is still in Claude Code, but it is not offered"
    );
    assert_eq!(claude.asked(), Vec::new());
}
