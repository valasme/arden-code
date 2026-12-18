//! The file the sessions are kept in between starts (ADR 0035): a SQLite database in the app's local
//! folder. The store keeps the sessions in memory while the app runs, and writes each change here.

use std::collections::HashSet;
use std::fmt;
use std::path::{Path, PathBuf};

use arden_core::error::ErrorCode;
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::Serialize;
use serde::de::DeserializeOwned;

use crate::model::{Item, Project, RewindIds, Session, Turn, TurnOrigin, TurnStatus};

/// The version of the tables, kept in SQLite's `user_version`. Each later version comes with the
/// migration that brings the file up to it from the one before.
const VERSION: i64 = 13;
/// The version files kept while versions 10 and 11 were added and the version did not move: such a
/// file holds the columns of version 9, 10 or 11, and they say which.
const STUCK_VERSION: i64 = 9;

/// The tables of version 1, which every file starts from.
pub(crate) const TABLES: &str = "
CREATE TABLE meta (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
) STRICT;

CREATE TABLE projects (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    path TEXT NOT NULL,
    position INTEGER NOT NULL
) STRICT;

CREATE TABLE sessions (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES projects (id),
    agent TEXT NOT NULL,
    title TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    used INTEGER NOT NULL,
    pinned INTEGER,
    archived INTEGER,
    archived_at TEXT,
    linked_from TEXT REFERENCES sessions (id) ON DELETE SET NULL
) STRICT;

CREATE TABLE turns (
    id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    prompt TEXT NOT NULL,
    started_at TEXT NOT NULL,
    status TEXT NOT NULL,
    items TEXT NOT NULL
) STRICT;

CREATE INDEX turns_of_a_session ON turns (session_id, position);
";

/// The migrations, each bringing the file to the version after the one it starts from: the first
/// brings version 1 to version 2.
pub(crate) const MIGRATIONS: &[&str] = &[
    // Version 2: the agent's own conversation for each session, to carry on after a restart
    // (ADR 0039).
    "ALTER TABLE sessions ADD COLUMN conversation TEXT;",
    // Version 3: whether the person trusts each project's folder (ADR 0039).
    "ALTER TABLE projects ADD COLUMN trusted INTEGER NOT NULL DEFAULT 0;",
    // Version 4: the model each session works with, none for the agent's own setting (ADR 0041).
    "ALTER TABLE sessions ADD COLUMN model TEXT;",
    // Version 5: the effort each session works with, none for the agent's own setting (ADR 0041).
    "ALTER TABLE sessions ADD COLUMN effort TEXT;",
    // Version 6: how full each session's context window is, as its agent last reported (ADR 0044).
    "ALTER TABLE sessions ADD COLUMN context_window TEXT;",
    // Version 7: how freely each session's agent may act before it asks, none for Manual (ADR 0044).
    "ALTER TABLE sessions ADD COLUMN permission_mode TEXT;",
    // Version 8: the ids a rewind needs of each Claude turn: its message's and its last assistant
    // entry's, none for a turn sent before (ADR 0071).
    "ALTER TABLE turns ADD COLUMN message_id TEXT;
     ALTER TABLE turns ADD COLUMN last_entry_id TEXT;",
    // Version 9: the entry of each session's agent conversation to resume at after a rewind of its
    // turns, until the agent has answered there (ADR 0071).
    "ALTER TABLE sessions ADD COLUMN resume_at TEXT;",
    // Version 10: the folders outside its project each session's agent may also work in, and how
    // they changed since its last message, each as a JSON list, none for none (ADR 0074).
    "ALTER TABLE sessions ADD COLUMN added_folders TEXT;
     ALTER TABLE sessions ADD COLUMN folder_changes TEXT;",
    // Version 11: whether each session's agent conversation is the one of the session it was copied
    // from, which the agent carries on in a copy of, until it has answered there (ADR 0076).
    "ALTER TABLE sessions ADD COLUMN copied INTEGER NOT NULL DEFAULT 0;",
    // Version 12: what started each turn, as JSON, none for the person's message: a turn the agent
    // started by itself keeps the summaries of the background work that finished (ADR 0077).
    "ALTER TABLE turns ADD COLUMN origin TEXT;",
    // Version 13: whether the person chose each session's name, which a name from its agent then
    // leaves as it is (ADR 0097).
    "ALTER TABLE sessions ADD COLUMN named INTEGER NOT NULL DEFAULT 0;",
];

/// What kind of trouble the file is in, which decides what is done about it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fault {
    /// SQLite found the file damaged, or not a database at all. Only such a file is set aside.
    Damaged,
    /// The file was made by a newer Arden Code. It is left as it is, for that version.
    Newer,
    /// Anything else: the file is in use, cannot be reached, or holds a value this version does
    /// not understand. It is left as it is.
    Other,
}

/// What went wrong with the file, in words for the logs, and what kind of trouble it is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DatabaseError {
    pub message: String,
    pub fault: Fault,
}

impl DatabaseError {
    fn other(message: String) -> Self {
        Self {
            message,
            fault: Fault::Other,
        }
    }
}

impl fmt::Display for DatabaseError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl From<rusqlite::Error> for DatabaseError {
    fn from(error: rusqlite::Error) -> Self {
        let damaged = matches!(
            error.sqlite_error_code(),
            Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase)
        );
        Self {
            message: error.to_string(),
            fault: if damaged {
                Fault::Damaged
            } else {
                Fault::Other
            },
        }
    }
}

impl From<serde_json::Error> for DatabaseError {
    fn from(error: serde_json::Error) -> Self {
        Self::other(error.to_string())
    }
}

impl From<std::io::Error> for DatabaseError {
    fn from(error: std::io::Error) -> Self {
        Self::other(error.to_string())
    }
}

/// Where a session stands in the sidebar's lists: numbers that only grow, given when it was last
/// used, pinned and archived.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Order {
    /// When it was last used: the most recently used is listed first.
    pub used: u64,
    /// When it was pinned, while it is: the first pinned is listed first.
    pub pinned: Option<u64>,
    /// When it was archived, while it is: the last archived is listed first.
    pub archived: Option<u64>,
}

/// A session as the file lists it: everything but its turns, which are read when it is opened.
pub struct SavedSession {
    pub session: Session,
    pub order: Order,
    /// The agent's own conversation, once the agent has answered in it.
    pub conversation: Option<String>,
    /// The entry of that conversation to resume at, after a rewind (ADR 0071).
    pub resume_at: Option<String>,
    /// Whether that conversation is the one of the session it was copied from (ADR 0076).
    pub copied: bool,
    /// Whether the person chose its name (ADR 0097).
    pub named: bool,
    /// How many turns it has, so the list can say so without reading them.
    pub turns: usize,
}

/// Everything the file holds but the turns.
pub struct Saved {
    /// The projects, in the order they were opened, the Playground first.
    pub projects: Vec<Project>,
    pub sessions: Vec<SavedSession>,
    /// The last number given to an id, so the next one is new.
    pub last_id: u64,
    /// The session that was opened last, if any.
    pub last_open: Option<String>,
}

/// The name serde gives a value, such as `demo` for `AgentKind::Demo`.
fn name_of(value: impl Serialize) -> rusqlite::Result<String> {
    match serde_json::to_value(value) {
        Ok(serde_json::Value::String(name)) => Ok(name),
        Ok(other) => Err(rusqlite::Error::ToSqlConversionFailure(
            format!("{other} is not a name").into(),
        )),
        Err(error) => Err(rusqlite::Error::ToSqlConversionFailure(Box::new(error))),
    }
}

/// The value serde gives a name, the other way round from [`name_of`].
/// A value the file keeps as JSON text, such as a session's context window.
fn json_of(value: impl Serialize) -> rusqlite::Result<String> {
    serde_json::to_string(&value)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))
}

fn from_name<T: DeserializeOwned>(name: String) -> rusqlite::Result<T> {
    serde_json::from_value(serde_json::Value::String(name)).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(error))
    })
}

/// A number the file keeps as an `INTEGER`, which SQLite holds as a signed number.
fn stored(number: u64) -> i64 {
    i64::try_from(number).unwrap_or(i64::MAX)
}

fn put_project(
    transaction: &Transaction<'_>,
    project: &Project,
    position: usize,
) -> rusqlite::Result<()> {
    transaction.execute(
        "INSERT INTO projects (id, kind, name, path, position, trusted) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, name = excluded.name, path = excluded.path",
        params![
            project.id,
            name_of(project.kind)?,
            project.name,
            project.path,
            stored(position as u64),
            project.trusted
        ],
    )?;
    Ok(())
}

/// Whether a session is written for the first time, which must give it a row of its own, or over
/// its own row.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Write {
    New,
    Over,
}

// An upsert, never `INSERT OR REPLACE`: replacing a row deletes it first, and its turns with it. A
// new session is only inserted, so an id that is taken is refused rather than written over.
fn put_session(
    transaction: &Transaction<'_>,
    session: &Session,
    order: Order,
    write: Write,
) -> rusqlite::Result<()> {
    let insert =
        "INSERT INTO sessions (id, project_id, agent, title, created_at, updated_at, used, pinned,
             archived, archived_at, linked_from, model, effort, context_window, permission_mode,
             added_folders, folder_changes)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)";
    let upsert = format!(
        "{insert}
         ON CONFLICT (id) DO UPDATE SET project_id = excluded.project_id, agent = excluded.agent,
             title = excluded.title, updated_at = excluded.updated_at,
             used = excluded.used, pinned = excluded.pinned, archived = excluded.archived,
             archived_at = excluded.archived_at, linked_from = excluded.linked_from,
             model = excluded.model, effort = excluded.effort,
             context_window = excluded.context_window,
             permission_mode = excluded.permission_mode,
             added_folders = excluded.added_folders,
             folder_changes = excluded.folder_changes"
    );
    transaction.execute(
        if write == Write::New { insert } else { &upsert },
        params![
            session.id,
            session.project_id,
            name_of(session.agent)?,
            session.title,
            session.created_at,
            session.updated_at,
            stored(order.used),
            order.pinned.map(stored),
            order.archived.map(stored),
            session.archived_at,
            session.linked_from,
            session.model.as_ref().map(name_of).transpose()?,
            session.effort.map(name_of).transpose()?,
            session.context_window.as_ref().map(json_of).transpose()?,
            name_of(session.permission_mode)?,
            (!session.added_folders.is_empty())
                .then(|| json_of(&session.added_folders))
                .transpose()?,
            (!session.folder_changes.is_empty())
                .then(|| json_of(&session.folder_changes))
                .transpose()?,
        ],
    )?;
    Ok(())
}

fn put_turn(
    transaction: &Transaction<'_>,
    session_id: &str,
    position: usize,
    turn: &Turn,
) -> rusqlite::Result<()> {
    let items = serde_json::to_string(&turn.items)
        .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
    let written = transaction.execute(
        "INSERT INTO turns (id, session_id, position, prompt, started_at, status, items,
             message_id, last_entry_id, origin)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT (id) DO UPDATE SET status = excluded.status, items = excluded.items,
             message_id = excluded.message_id, last_entry_id = excluded.last_entry_id
         WHERE turns.session_id = excluded.session_id",
        params![
            turn.id,
            session_id,
            stored(position as u64),
            turn.prompt,
            turn.started_at,
            name_of(turn.status)?,
            items,
            turn.rewind.message,
            turn.rewind.last_entry,
            (turn.origin != TurnOrigin::Message)
                .then(|| json_of(&turn.origin))
                .transpose()?,
        ],
    )?;
    // Nothing changed: the id is a turn of another session's, which is never written over.
    if written == 0 {
        return Err(rusqlite::Error::ToSqlConversionFailure(
            format!("turn {} belongs to another session", turn.id).into(),
        ));
    }
    Ok(())
}

/// A turn as the file keeps it, or what keeps it from being read.
/// A turn's row, each column as the text it holds, as [`Database::saved_turn`] says.
fn read_saved_turn(
    connection: &Connection,
    session_id: &str,
    turn_id: &str,
) -> Result<Option<String>, DatabaseError> {
    let mut statement =
        connection.prepare("SELECT * FROM turns WHERE session_id = ?1 AND id = ?2")?;
    let names: Vec<String> = statement.column_names().map(str::to_owned).collect();
    let row = statement
        .query_row([session_id, turn_id], |row| {
            let mut columns = serde_json::Map::new();
            for (at, name) in names.iter().enumerate() {
                let value = match row.get_ref(at)? {
                    rusqlite::types::ValueRef::Null => serde_json::Value::Null,
                    rusqlite::types::ValueRef::Integer(number) => number.into(),
                    rusqlite::types::ValueRef::Real(number) => number.into(),
                    rusqlite::types::ValueRef::Text(text)
                    | rusqlite::types::ValueRef::Blob(text) => {
                        String::from_utf8_lossy(text).into_owned().into()
                    }
                };
                columns.insert(name.clone(), value);
            }
            Ok(serde_json::Value::Object(columns))
        })
        .optional()?;
    Ok(row.map(|row| serde_json::to_string_pretty(&row).unwrap_or_default()))
}

/// The turns of a session, in order, as [`Database::turns`] says.
fn read_turns(connection: &Connection, session_id: &str) -> Result<Vec<Turn>, DatabaseError> {
    let mut statement = connection.prepare(
        "SELECT id, prompt, started_at, status, items, message_id, last_entry_id, origin
         FROM turns WHERE session_id = ?1 ORDER BY position",
    )?;
    let rows = statement
        .query_map([session_id], |row| {
            let id = row.get::<_, String>(0)?;
            let prompt = row.get::<_, String>(1).unwrap_or_default();
            Ok((id, prompt, read_turn(row)))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .into_iter()
        .map(|(id, prompt, turn)| {
            turn.unwrap_or_else(|error| {
                tracing::warn!(session = %session_id, turn = %id, %error, "a saved turn could not be read");
                unreadable_turn(id, prompt, &error)
            })
        })
        .collect())
}

fn read_turn(row: &rusqlite::Row<'_>) -> Result<Turn, DatabaseError> {
    let items: String = row.get(4)?;
    let origin: Option<String> = row.get(7)?;
    let mut turn = Turn {
        id: row.get(0)?,
        prompt: row.get(1)?,
        // An origin the file cannot give back is read as a message's: the turn shows with no
        // message, and without what finished.
        origin: origin
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default(),
        started_at: row.get(2)?,
        status: from_name(row.get(3)?)?,
        items: serde_json::from_str::<Vec<Item>>(&items)?,
        rewind: RewindIds {
            message: row.get(5)?,
            last_entry: row.get(6)?,
        },
    };
    // A reply written while it waited for the person, and never finished, is over.
    if turn.status != TurnStatus::Running {
        turn.settle();
    }
    Ok(turn)
}

/// What stands for a turn the file cannot give back: a failed turn with the person's message, when
/// that can be read, whose only item says so with the turn's id for the logs. It cannot be rewound
/// to.
fn unreadable_turn(id: String, prompt: String, error: &DatabaseError) -> Turn {
    Turn {
        prompt,
        origin: TurnOrigin::default(),
        started_at: String::new(),
        status: TurnStatus::Failed,
        items: vec![Item::Error {
            id: format!("{id}-unreadable"),
            message: format!("the saved turn {id} could not be read: {error}"),
            code: Some(ErrorCode::TurnUnreadable),
        }],
        rewind: RewindIds::default(),
        id,
    }
}

/// The sessions file, open.
pub struct Database {
    connection: Connection,
    /// The file, when there is one, for a reader of its own (ADR 0101).
    file: Option<PathBuf>,
}

/// Reads a session's turns from the file through a connection of its own that only reads, so the
/// store need not hold its lock meanwhile (ADR 0101).
pub struct TurnReader {
    file: PathBuf,
}

impl TurnReader {
    /// As [`Database::turns`].
    ///
    /// # Errors
    ///
    /// When the file cannot be opened or the turns cannot be read.
    pub fn turns(&self, session_id: &str) -> Result<Vec<Turn>, DatabaseError> {
        let connection = Connection::open_with_flags(
            &self.file,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        read_turns(&connection, session_id)
    }

    /// As [`Database::saved_turn`].
    ///
    /// # Errors
    ///
    /// When the file cannot be opened or the turn cannot be read.
    pub fn saved_turn(
        &self,
        session_id: &str,
        turn_id: &str,
    ) -> Result<Option<String>, DatabaseError> {
        let connection = Connection::open_with_flags(
            &self.file,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        read_saved_turn(&connection, session_id, turn_id)
    }
}

impl Database {
    /// A database that lives in memory only, and is gone when the app closes.
    ///
    /// # Panics
    ///
    /// When SQLite cannot make a database in memory, which only happens when memory runs out.
    #[must_use]
    pub fn in_memory() -> Self {
        let connection =
            Connection::open_in_memory().expect("SQLite can make a database in memory");
        let mut database = Self {
            connection,
            file: None,
        };
        database
            .prepare()
            .expect("a database in memory can be prepared");
        database
    }

    /// Opens the file, making it when it is not there, and brings its tables up to date.
    ///
    /// # Errors
    ///
    /// When the file cannot be opened or written, is not a database, or was made by a newer version
    /// of Arden Code.
    pub fn open(file: &Path) -> Result<Self, DatabaseError> {
        if let Some(folder) = file.parent() {
            std::fs::create_dir_all(folder)?;
        }
        let connection = Connection::open(file)?;
        // Write-ahead logging, and a sync at each checkpoint rather than at each change: a power cut
        // can lose the last change, never the file.
        connection
            .pragma_update_and_check(None, "journal_mode", "WAL", |row| row.get::<_, String>(0))?;
        let mut database = Self {
            connection,
            file: Some(file.to_path_buf()),
        };
        database.prepare()?;
        Ok(database)
    }

    fn prepare(&mut self) -> Result<(), DatabaseError> {
        self.connection
            .pragma_update(None, "synchronous", "NORMAL")?;
        self.connection.pragma_update(None, "foreign_keys", true)?;
        // What is deleted is overwritten, so the text of a deleted session does not stay in the file.
        self.connection.pragma_update(None, "secure_delete", true)?;
        let version: i64 = self
            .connection
            .pragma_query_value(None, "user_version", |row| row.get(0))?;
        let version = if version == STUCK_VERSION {
            self.version_by_columns()?
        } else {
            version
        };
        if version > VERSION {
            return Err(DatabaseError {
                message: format!(
                    "the file is version {version}, made by a newer Arden Code; this one reads version {VERSION}"
                ),
                fault: Fault::Newer,
            });
        }
        if version == VERSION {
            return Ok(());
        }
        let transaction = self.connection.transaction()?;
        if version == 0 {
            transaction.execute_batch(TABLES)?;
        }
        let from = usize::try_from(version.max(1) - 1).unwrap_or_default();
        for migration in &MIGRATIONS[from..] {
            transaction.execute_batch(migration)?;
        }
        transaction.pragma_update(None, "user_version", VERSION)?;
        transaction.commit()?;
        Ok(())
    }

    /// The version a file marked as [`STUCK_VERSION`] is at, by the columns its sessions have.
    fn version_by_columns(&self) -> rusqlite::Result<i64> {
        let mut statement = self
            .connection
            .prepare("SELECT name FROM pragma_table_info('sessions')")?;
        let columns = statement
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<HashSet<_>>>()?;
        Ok(if columns.contains("copied") {
            11
        } else if columns.contains("added_folders") {
            10
        } else {
            STUCK_VERSION
        })
    }

    /// Reads what the file holds, apart from the turns. The Playground is written with its folder of
    /// today, and a reply that was still running when the app last closed is marked as failed.
    ///
    /// # Errors
    ///
    /// When the file cannot be read or holds something this version cannot understand.
    pub fn load(&mut self, playground: &Project) -> Result<Saved, DatabaseError> {
        let transaction = self.connection.transaction()?;
        put_project(&transaction, playground, 0)?;
        transaction.execute(
            "UPDATE turns SET status = 'failed' WHERE status = 'running'",
            [],
        )?;
        transaction.commit()?;

        let mut statement = self.connection.prepare(
            "SELECT id, kind, name, path, trusted FROM projects ORDER BY position, rowid",
        )?;
        let projects = statement
            .query_map([], |row| {
                Ok(Project {
                    id: row.get(0)?,
                    kind: from_name(row.get(1)?)?,
                    name: row.get(2)?,
                    path: row.get(3)?,
                    trusted: row.get(4)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let mut statement = self.connection.prepare(
            "SELECT id, project_id, agent, title, created_at, updated_at, used, pinned, archived,
                archived_at, linked_from, conversation, model, effort, context_window,
                permission_mode, resume_at, added_folders, folder_changes, copied, named,
                (SELECT COUNT(*) FROM turns WHERE turns.session_id = sessions.id)
             FROM sessions ORDER BY rowid",
        )?;
        let sessions = statement
            .query_map([], |row| {
                let number = |value: i64| u64::try_from(value).unwrap_or_default();
                let order = Order {
                    used: number(row.get(6)?),
                    pinned: row.get::<_, Option<i64>>(7)?.map(number),
                    archived: row.get::<_, Option<i64>>(8)?.map(number),
                };
                Ok(SavedSession {
                    session: Session {
                        id: row.get(0)?,
                        project_id: row.get(1)?,
                        agent: from_name(row.get(2)?)?,
                        title: row.get(3)?,
                        created_at: row.get(4)?,
                        updated_at: row.get(5)?,
                        pinned: order.pinned.is_some(),
                        archived_at: row.get(9)?,
                        linked_from: row.get(10)?,
                        model: row
                            .get::<_, Option<String>>(12)?
                            .map(from_name)
                            .transpose()?,
                        effort: row
                            .get::<_, Option<String>>(13)?
                            .map(from_name)
                            .transpose()?,
                        // A figure the file cannot give back is left out: the next reply reports it.
                        context_window: row
                            .get::<_, Option<String>>(14)?
                            .and_then(|text| serde_json::from_str(&text).ok()),
                        // A mode this version does not know is read as Manual, which asks.
                        permission_mode: row
                            .get::<_, Option<String>>(15)?
                            .and_then(|name| from_name(name).ok())
                            .unwrap_or_default(),
                        // A list the file cannot give back is read as none: the person adds the
                        // folders again.
                        added_folders: row
                            .get::<_, Option<String>>(17)?
                            .and_then(|text| serde_json::from_str(&text).ok())
                            .unwrap_or_default(),
                        // Changes the file cannot give back go unsaid.
                        folder_changes: row
                            .get::<_, Option<String>>(18)?
                            .and_then(|text| serde_json::from_str(&text).ok())
                            .unwrap_or_default(),
                        turns: Vec::new(),
                        earlier_turns: 0,
                    },
                    order,
                    conversation: row.get(11)?,
                    resume_at: row.get(16)?,
                    copied: row.get(19)?,
                    named: row.get(20)?,
                    turns: usize::try_from(row.get::<_, i64>(21)?).unwrap_or_default(),
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        // The count is checked against what the file holds, so an id is never given twice even
        // when the count was lost or is behind.
        let last_id = self
            .meta("last_id")?
            .and_then(|value| value.parse::<u64>().ok())
            .unwrap_or_default()
            .max(self.highest_number()?);
        let last_open = self.meta("last_open")?;

        Ok(Saved {
            projects,
            sessions,
            last_id,
            last_open,
        })
    }

    /// The highest number the file has given: in an id such as `session-12`, or in a place in the
    /// sidebar's lists.
    fn highest_number(&self) -> rusqlite::Result<u64> {
        let mut statement = self.connection.prepare(
            "SELECT id FROM projects UNION ALL SELECT id FROM sessions UNION ALL SELECT id FROM turns",
        )?;
        let in_ids = statement
            .query_map([], |row| row.get::<_, String>(0))?
            .filter_map(|id| {
                id.ok()?
                    .rsplit_once('-')
                    .and_then(|(_, number)| number.parse::<u64>().ok())
            })
            .max()
            .unwrap_or_default();
        let in_places: i64 = self.connection.query_row(
            "SELECT MAX(COALESCE(MAX(used), 0), COALESCE(MAX(pinned), 0), COALESCE(MAX(archived), 0))
             FROM sessions",
            [],
            |row| row.get(0),
        )?;
        Ok(in_ids.max(u64::try_from(in_places).unwrap_or_default()))
    }

    fn meta(&self, key: &str) -> rusqlite::Result<Option<String>> {
        self.connection
            .query_row("SELECT value FROM meta WHERE key = ?1", [key], |row| {
                row.get(0)
            })
            .optional()
    }

    /// The turns of a session, in order. A turn the file cannot give back stands in its place as a
    /// failed turn that says so and names it, so the others can still be read; its row is left as
    /// it is.
    ///
    /// # Errors
    ///
    /// When they cannot be read.
    pub fn turns(&self, session_id: &str) -> Result<Vec<Turn>, DatabaseError> {
        read_turns(&self.connection, session_id)
    }

    /// A turn as the file has it, each column as text, as JSON, or none when there is no such turn.
    ///
    /// # Errors
    ///
    /// When it cannot be read.
    pub fn saved_turn(
        &self,
        session_id: &str,
        turn_id: &str,
    ) -> Result<Option<String>, DatabaseError> {
        read_saved_turn(&self.connection, session_id, turn_id)
    }

    /// A reader of the turns that needs no lock on this database, or none for a database in
    /// memory, which only this connection reaches.
    #[must_use]
    pub fn reader(&self) -> Option<TurnReader> {
        self.file.clone().map(|file| TurnReader { file })
    }

    /// Makes one change in one transaction, and keeps the last number given to an id with it.
    fn write(
        &mut self,
        last_id: u64,
        change: impl FnOnce(&Transaction<'_>) -> rusqlite::Result<()>,
    ) -> Result<(), DatabaseError> {
        let transaction = self.connection.transaction()?;
        change(&transaction)?;
        transaction.execute(
            "INSERT INTO meta (key, value) VALUES ('last_id', ?1)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            [last_id.to_string()],
        )?;
        transaction.commit()?;
        Ok(())
    }

    /// Remembers the session that was opened last.
    ///
    /// # Errors
    ///
    /// When the file cannot be written.
    pub fn save_last_open(&mut self, session_id: &str, last_id: u64) -> Result<(), DatabaseError> {
        self.write(last_id, |transaction| {
            transaction.execute(
                "INSERT INTO meta (key, value) VALUES ('last_open', ?1)
                 ON CONFLICT (key) DO UPDATE SET value = excluded.value",
                [session_id],
            )?;
            Ok(())
        })
    }

    /// Deletes a session and its turns, and forgets it as the session opened last when
    /// `forget_last_open` says it was. Sessions linked from it lose their link. What they held is overwritten in the file (`secure_delete`),
    /// and the log of changes is folded into the file and emptied, so no earlier copy of it stays.
    ///
    /// # Errors
    ///
    /// When the file cannot be written.
    pub fn delete_session(
        &mut self,
        session_id: &str,
        forget_last_open: bool,
        last_id: u64,
    ) -> Result<(), DatabaseError> {
        self.write(last_id, |transaction| {
            transaction.execute("DELETE FROM sessions WHERE id = ?1", [session_id])?;
            if forget_last_open {
                transaction.execute("DELETE FROM meta WHERE key = 'last_open'", [])?;
            }
            Ok(())
        })?;
        self.scrub();
        Ok(())
    }

    /// Deletes a project at its place in the list, with its sessions and their turns, as
    /// `delete_session` deletes one session; the projects after it move up a place. Forgets the
    /// session opened last when `forget_last_open` says it was one of them.
    ///
    /// # Errors
    ///
    /// When the file cannot be written.
    pub fn delete_project(
        &mut self,
        project_id: &str,
        position: usize,
        forget_last_open: bool,
        last_id: u64,
    ) -> Result<(), DatabaseError> {
        let position = i64::try_from(position).unwrap_or(i64::MAX);
        self.write(last_id, |transaction| {
            transaction.execute("DELETE FROM sessions WHERE project_id = ?1", [project_id])?;
            transaction.execute("DELETE FROM projects WHERE id = ?1", [project_id])?;
            transaction.execute(
                "UPDATE projects SET position = position - 1 WHERE position > ?1",
                [position],
            )?;
            if forget_last_open {
                transaction.execute("DELETE FROM meta WHERE key = 'last_open'", [])?;
            }
            Ok(())
        })?;
        self.scrub();
        Ok(())
    }

    /// Clears what was deleted out of the write-ahead log too. The deletion is saved already, so a
    /// failure here is only logged: the next checkpoint clears it.
    fn scrub(&self) {
        if let Err(error) = self
            .connection
            .query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))
        {
            tracing::warn!(%error, "what was deleted could not be cleared from the log yet");
        }
    }

    /// Remembers the agent's own conversation for a session, to carry on in it after a restart. The
    /// agent has answered in it as it is now, so the entry it was to resume at is forgotten.
    ///
    /// # Errors
    ///
    /// When the file cannot be written.
    pub fn save_conversation(
        &mut self,
        session_id: &str,
        conversation: &str,
        last_id: u64,
    ) -> Result<(), DatabaseError> {
        self.write(last_id, |transaction| {
            transaction.execute(
                "UPDATE sessions SET conversation = ?2, resume_at = NULL, copied = 0 WHERE id = ?1",
                [session_id, conversation],
            )?;
            Ok(())
        })
    }

    /// Drops a session's turns from the one at `from` on, after a rewind, and writes the session
    /// with the agent conversation to carry on and the entry to resume it at (ADR 0071).
    ///
    /// # Errors
    ///
    /// When the file cannot be written.
    pub fn cut_turns(
        &mut self,
        session: &Session,
        order: Order,
        from: usize,
        conversation: Option<&str>,
        resume_at: Option<&str>,
        last_id: u64,
    ) -> Result<(), DatabaseError> {
        let from = i64::try_from(from).unwrap_or(i64::MAX);
        self.write(last_id, |transaction| {
            put_session(transaction, session, order, Write::Over)?;
            transaction.execute(
                "DELETE FROM turns WHERE session_id = ?1 AND position >= ?2",
                params![session.id, from],
            )?;
            transaction.execute(
                "UPDATE sessions SET conversation = ?2, resume_at = ?3 WHERE id = ?1",
                params![session.id, conversation, resume_at],
            )?;
            Ok(())
        })
    }

    /// Remembers that the person trusts a project's folder.
    ///
    /// # Errors
    ///
    /// When the file cannot be written.
    pub fn save_trust(&mut self, project_id: &str, last_id: u64) -> Result<(), DatabaseError> {
        self.write(last_id, |transaction| {
            transaction.execute(
                "UPDATE projects SET trusted = 1 WHERE id = ?1",
                [project_id],
            )?;
            Ok(())
        })
    }

    /// Writes a project that was opened, at its place in the list.
    ///
    /// # Errors
    ///
    /// When the file cannot be written.
    pub fn save_project(
        &mut self,
        project: &Project,
        position: usize,
        last_id: u64,
    ) -> Result<(), DatabaseError> {
        self.write(last_id, |transaction| {
            put_project(transaction, project, position)
        })
    }

    /// Writes a session, but not its turns.
    ///
    /// # Errors
    ///
    /// When the file cannot be written.
    pub fn save_session(
        &mut self,
        session: &Session,
        order: Order,
        last_id: u64,
    ) -> Result<(), DatabaseError> {
        self.write(last_id, |transaction| {
            put_session(transaction, session, order, Write::Over)
        })
    }

    /// Writes a session, but not its turns, with the name the person chose for it (ADR 0097).
    ///
    /// # Errors
    ///
    /// When the file cannot be written.
    pub fn save_name(
        &mut self,
        session: &Session,
        order: Order,
        last_id: u64,
    ) -> Result<(), DatabaseError> {
        self.write(last_id, |transaction| {
            put_session(transaction, session, order, Write::Over)?;
            transaction.execute("UPDATE sessions SET named = 1 WHERE id = ?1", [&session.id])?;
            Ok(())
        })
    }

    /// Writes a session that is new. An id that a saved session has already is refused.
    ///
    /// # Errors
    ///
    /// When the file cannot be written, or the id is taken.
    pub fn create_session(
        &mut self,
        session: &Session,
        order: Order,
        last_id: u64,
    ) -> Result<(), DatabaseError> {
        self.write(last_id, |transaction| {
            put_session(transaction, session, order, Write::New)
        })
    }

    /// Writes a session and some of its turns, each with its place in the session, at once.
    ///
    /// # Errors
    ///
    /// When the file cannot be written.
    pub fn save_session_and_turns(
        &mut self,
        session: &Session,
        order: Order,
        turns: &[(usize, &Turn)],
        last_id: u64,
    ) -> Result<(), DatabaseError> {
        self.write(last_id, |transaction| {
            put_session(transaction, session, order, Write::Over)?;
            for (position, turn) in turns {
                put_turn(transaction, &session.id, *position, turn)?;
            }
            Ok(())
        })
    }

    /// Writes a new session copied from another one, with its turns and the other's agent
    /// conversation, which it carries on in a copy of, from `resume_at` if there is one (ADR 0076),
    /// and whether the person chose its name (ADR 0097): all of it, or nothing.
    ///
    /// # Errors
    ///
    /// When the file cannot be written.
    pub fn save_copy(
        &mut self,
        session: &Session,
        order: Order,
        conversation: Option<&str>,
        resume_at: Option<&str>,
        named: bool,
        last_id: u64,
    ) -> Result<(), DatabaseError> {
        self.write(last_id, |transaction| {
            put_session(transaction, session, order, Write::New)?;
            for (position, turn) in session.turns.iter().enumerate() {
                put_turn(transaction, &session.id, position, turn)?;
            }
            transaction.execute(
                "UPDATE sessions SET conversation = ?2, resume_at = ?3, copied = 1, named = ?4
                 WHERE id = ?1",
                params![session.id, conversation, resume_at, named],
            )?;
            Ok(())
        })
    }

    /// Writes a turn as it is now, at its place in its session.
    ///
    /// # Errors
    ///
    /// When the file cannot be written.
    pub fn save_turn(
        &mut self,
        session_id: &str,
        position: usize,
        turn: &Turn,
        last_id: u64,
    ) -> Result<(), DatabaseError> {
        self.write(last_id, |transaction| {
            put_turn(transaction, session_id, position, turn)
        })
    }
}
