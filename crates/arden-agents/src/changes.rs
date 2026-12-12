//! Changes: a project folder's uncommitted changes, as Git sees them (ADR 0070).
//!
//! Arden Code runs the person's own `git`, read-only, in the project's folder, and only in a
//! project the person trusts: a repository's own config can make Git run programs. Every `git`
//! runs with optional locks and the filesystem monitor off, and without external diff tools or
//! text conversion. Files Git does not track yet are read by Arden Code itself.
//!
//! Changes shows each file as it is in the folder against the last commit, staged or not. A
//! change that is staged while the file in the folder is back as the last commit has it is shown
//! too, marked as staged only, since committing would commit it.
//!
//! Git's answers are read as bytes, as it writes them: a file's name need not be UTF-8 on Linux.

use std::collections::HashSet;
use std::ffi::OsString;
use std::fmt::Write as _;
use std::io::{self, BufRead};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use arden_process::command::Arg;
use arden_process::resolve::{Lookup, Resolved};
use arden_process::supervisor::Supervisor;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::git_clis::GIT_INSTALL_URL;

/// How long one `git` may take before it is ended.
const PATIENCE: Duration = Duration::from_secs(30);

/// A file with more changed lines than this says so instead of showing them.
pub const LINE_LIMIT: u32 = 2_000;
/// A file whose changed lines, with those around them, hold more text than this says so instead
/// of showing them, however few they are: one line can be a whole minified file.
const TEXT_LIMIT: usize = 1024 * 1024;

/// What Changes shows for a project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase", tag = "state")]
pub enum Changes {
    /// The files changed since the last commit, or not tracked yet, by path. None: nothing changed.
    Files { files: Vec<ChangedFile> },
    /// The project's folder is not inside a Git repository.
    NotARepository,
    /// No `git` was found. Get Git opens the page Settings → Git links to.
    #[serde(rename_all = "camelCase")]
    GitMissing { install_url: String },
    /// The person has not trusted the project, so Git is not run in it.
    Untrusted,
}

/// One changed file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    /// The path relative to the project's folder, with `/` between its parts. A byte of a name
    /// that is not UTF-8 is written as `\xFF` is.
    pub path: String,
    /// Where a renamed file was, relative to the project's folder, written as `path` is.
    pub old_path: Option<String>,
    pub kind: ChangeKind,
    /// How many lines it adds. None for a file Git does not track that is too large to read
    /// through to count them.
    pub added: Option<u32>,
    pub removed: u32,
    pub body: ChangeBody,
    /// What changed besides its lines, if anything: its type, or whether it can be run.
    pub note: Option<ChangeNote>,
    /// The change is staged, while the file in the folder is as the last commit has it: the
    /// folder does not show it, but committing would commit it.
    pub staged_only: bool,
}

/// How a file changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ChangeKind {
    Created,
    Modified,
    Deleted,
    Renamed,
}

/// What changed about a file besides its lines.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase", tag = "note")]
pub enum ChangeNote {
    /// It is another type of entry than it was, such as a file that became a symbolic link.
    TypeChanged { from: EntryType, to: EntryType },
    /// It can be run now, or can no longer be run.
    Executable { now: bool },
}

/// What a path in a repository is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum EntryType {
    File,
    SymbolicLink,
    /// Another repository inside this one, recorded as one of its commits.
    Submodule,
}

/// What a changed file shows when it is opened.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", tag = "body")]
pub enum ChangeBody {
    /// Its changed lines, in hunks. None when only its name, type or mode changed.
    Lines { hunks: Vec<Hunk> },
    /// A binary file, whose lines are not shown.
    Binary,
    /// More than [`LINE_LIMIT`] changed lines, or more text than is shown, which is not shown.
    TooLarge,
    /// A file Git does not track that could not be read, with why.
    Unreadable { cause: String },
}

/// One run of changed lines with the lines around them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Hunk {
    /// Git's line for the hunk, such as `@@ -1,3 +1,4 @@ fn main()`.
    pub header: String,
    pub lines: Vec<ChangeLine>,
}

/// One line of a hunk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChangeLine {
    pub kind: LineKind,
    /// The line, without its `+`, `-` or space.
    pub text: String,
}

/// Whether a line was added, removed, or is there for context.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum LineKind {
    Added,
    Removed,
    Context,
    /// Not a line: Git's note that the line before it is the last of its file and has no newline
    /// at its end. Its text is empty.
    NoNewline,
}

/// Why Changes could not be read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChangesError {
    /// `git` could not be started, or took too long.
    CouldNotRun(String),
    /// `git` ended with an error, or wrote what Arden Code does not understand.
    Failed(String),
}

impl std::fmt::Display for ChangesError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::CouldNotRun(message) => write!(formatter, "git could not run: {message}"),
            Self::Failed(message) => write!(formatter, "git failed: {message}"),
        }
    }
}

impl std::error::Error for ChangesError {}

/// Reads projects' changes with the person's `git`.
#[derive(Debug)]
pub struct GitChanges {
    supervisor: Arc<Supervisor>,
    /// Where to look for `git`: this process's `PATH`, unless a test gives another.
    search_path: Option<OsString>,
}

/// What one `git` did: its exit code, what was read of its answer, and what it wrote as errors.
struct Ran<T> {
    exit_code: Option<i32>,
    answer: T,
    errors: String,
}

impl<T> Ran<T> {
    /// Its answer, when it ended well.
    fn succeeded(self) -> Result<T, ChangesError> {
        if self.exit_code == Some(0) {
            Ok(self.answer)
        } else {
            Err(ChangesError::Failed(self.errors.trim().to_owned()))
        }
    }
}

/// A changed file found by a diff, with its path as Git wrote it.
struct Found {
    path: Vec<u8>,
    file: ChangedFile,
}

impl GitChanges {
    /// Looks for `git` on this process's `PATH`.
    #[must_use]
    pub const fn new(supervisor: Arc<Supervisor>) -> Self {
        Self {
            supervisor,
            search_path: None,
        }
    }

    /// Looks for `git` in the folders of `search_path` instead.
    #[must_use]
    pub const fn with_search_path(supervisor: Arc<Supervisor>, search_path: OsString) -> Self {
        Self {
            supervisor,
            search_path: Some(search_path),
        }
    }

    /// The changes in `folder`, which the person trusts.
    ///
    /// # Errors
    ///
    /// Says why `git` could not run or failed. A folder that is in a repository Git could not
    /// open is an error, not a folder outside any repository.
    pub fn read(&self, folder: &Path) -> Result<Changes, ChangesError> {
        let Some(git) = self.git() else {
            return Ok(Changes::GitMissing {
                install_url: GIT_INSTALL_URL.to_owned(),
            });
        };
        let found = self.run(&git, folder, LOCATE, read_all)?;
        if found.exit_code != Some(0) {
            return if in_a_repository(folder) {
                Err(ChangesError::Failed(found.errors.trim().to_owned()))
            } else {
                Ok(Changes::NotARepository)
            };
        }
        let found = String::from_utf8_lossy(&found.answer).into_owned();
        if !found.lines().any(|line| line.trim() == "true") {
            return Ok(Changes::NotARepository);
        }
        let commit = self.run(&git, folder, LAST_COMMIT, read_all)?;
        let base = match commit.exit_code {
            Some(0) => "HEAD",
            // `--verify --quiet` ends with 1, and nothing more, when there is no commit yet.
            Some(1) if found.lines().any(|line| line.trim() == "sha256") => EMPTY_TREE_SHA256,
            Some(1) => EMPTY_TREE_SHA1,
            _ => return Err(ChangesError::Failed(commit.errors.trim().to_owned())),
        };

        let mut found = self.diff(&git, folder, base, &[])?;
        let mut known: HashSet<Vec<u8>> = found.iter().map(|file| file.path.clone()).collect();
        let staged = self
            .run(&git, folder, &staged_list(base), read_all)?
            .succeeded()?;
        let staged_only = raw_list(&mut staged.as_slice())
            .map_err(Unread::into_error)?
            .into_iter()
            .any(|raw| !known.contains(&raw.path));
        if staged_only {
            for mut staged in self.diff(&git, folder, base, &["--cached"])? {
                if known.insert(staged.path.clone()) {
                    staged.file.staged_only = true;
                    found.push(staged);
                }
            }
        }
        let untracked = self.run(&git, folder, UNTRACKED, read_all)?.succeeded()?;
        let mut files: Vec<ChangedFile> = found.into_iter().map(|found| found.file).collect();
        files.extend(
            untracked
                .split(|byte| *byte == 0)
                .filter(|path| !path.is_empty() && !path.ends_with(b"/"))
                // A file Git started tracking since the diff was read is already in it.
                .filter(|path| !known.contains(*path))
                .filter_map(|path| created(folder, path)),
        );
        files.sort_by(|file, other| file.path.cmp(&other.path));
        Ok(Changes::Files { files })
    }

    /// The person's `git`, when there is one.
    fn git(&self) -> Option<Resolved> {
        match &self.search_path {
            Some(search_path) => Lookup::of_this_platform().find("git", search_path),
            None => arden_process::resolve::resolve_from_environment("git"),
        }
    }

    /// The files of one diff against `base`, with `more` arguments, each with its lines.
    ///
    /// Git lists the files and writes their patch in one answer, so the two always agree, unless
    /// what Arden Code makes of them is wrong: each part of the patch must be the one of the file
    /// listed. When they do not match, the diff is read once more, then given up.
    fn diff(
        &self,
        git: &Resolved,
        folder: &Path,
        base: &'static str,
        more: &[&'static str],
    ) -> Result<Vec<Found>, ChangesError> {
        let args = diff(base, more);
        let mut problem = String::new();
        for _ in 0..2 {
            match self.run(git, folder, &args, changed_files)?.succeeded()? {
                Ok(found) => return Ok(found),
                Err(Unread::Mismatch(mismatch)) => problem = mismatch,
                Err(Unread::Io(error)) => {
                    return Err(ChangesError::CouldNotRun(format!(
                        "git's answer could not be read: {error}"
                    )));
                }
            }
        }
        Err(ChangesError::Failed(format!(
            "git's patch did not match its files: {problem}"
        )))
    }

    /// Runs `git` with the hardening flags and `args` in `folder`, giving its answer to `read` as
    /// it writes it.
    fn run<T: Send + 'static>(
        &self,
        git: &Resolved,
        folder: &Path,
        args: &[&'static str],
        read: impl FnOnce(&mut dyn BufRead) -> T + Send + 'static,
    ) -> Result<Ran<T>, ChangesError> {
        let args: Vec<Arg> = HARDENING
            .iter()
            .chain(args)
            .map(|arg| Arg::Literal(arg))
            .collect();
        let done = self
            .supervisor
            .read_in(
                "git",
                git,
                &args,
                folder,
                LOCATING_VARIABLES,
                PATIENCE,
                read,
            )
            .map_err(|error| ChangesError::CouldNotRun(error.to_string()))?;
        if done.timed_out {
            return Err(ChangesError::CouldNotRun("git took too long".to_owned()));
        }
        // Changes read from part of git's answer would be wrong changes.
        let answer = done.answer.map_err(|problem| {
            ChangesError::CouldNotRun(format!("git's answer was not read whole: {problem}"))
        })?;
        Ok(Ran {
            exit_code: done.exit_code,
            answer,
            errors: done.errors,
        })
    }
}

/// All of an answer, or nothing when it could not be read.
fn read_all(output: &mut dyn BufRead) -> Vec<u8> {
    let mut bytes = Vec::new();
    match output.read_to_end(&mut bytes) {
        Ok(_) => bytes,
        Err(_) => Vec::new(),
    }
}

/// Whether `folder` or a folder above it holds a `.git`: whether Git, failing in it, failed in a
/// repository rather than outside any.
fn in_a_repository(folder: &Path) -> bool {
    folder
        .ancestors()
        .any(|folder| folder.join(".git").symlink_metadata().is_ok())
}

/// What every `git` starts with: no optional locks, no filesystem monitor, paths as they are, and
/// no colors or pager.
const HARDENING: &[&str] = &[
    "--no-optional-locks",
    "--no-pager",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.quotePath=false",
    "-c",
    "color.ui=false",
];

/// Whether the folder is inside a repository's working tree, and how its objects are named.
const LOCATE: &[&str] = &["rev-parse", "--is-inside-work-tree", "--show-object-format"];
/// Succeeds when the repository has a commit.
const LAST_COMMIT: &[&str] = &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"];
/// The empty tree, what a repository with no commits is compared with.
const EMPTY_TREE_SHA1: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const EMPTY_TREE_SHA256: &str = "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321";

/// A diff of the folder against `base`, then `more`, inside the folder with paths relative to
/// it, renames found, and no external diff tool or text conversion: each changed file listed with
/// its modes and status, then the patch of each in the same order. A submodule's change is the
/// commits it moves between, whatever the person's `diff.submodule` says.
fn diff(base: &'static str, more: &[&'static str]) -> Vec<&'static str> {
    let mut args = vec![
        "diff",
        base,
        "--relative",
        "-M",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "--submodule=short",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "--unified=3",
        "--patch-with-raw",
        "-z",
    ];
    args.extend_from_slice(more);
    args
}

/// The files whose staged version differs from `base`, listed as [`diff`] lists them.
fn staged_list(base: &'static str) -> Vec<&'static str> {
    vec![
        "diff",
        "--cached",
        base,
        "--relative",
        "-M",
        "--no-ext-diff",
        "--no-textconv",
        "--raw",
        "-z",
    ]
}

/// The files inside the folder that Git does not track and nothing ignores, relative to it.
const UNTRACKED: &[&str] = &["ls-files", "--others", "--exclude-standard", "-z"];

/// Why a diff's answer could not be made into changed files.
enum Unread {
    Io(io::Error),
    /// Its list of files and its patch do not agree, with how.
    Mismatch(String),
}

impl From<io::Error> for Unread {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

impl Unread {
    fn into_error(self) -> ChangesError {
        match self {
            Self::Io(error) => ChangesError::CouldNotRun(error.to_string()),
            Self::Mismatch(problem) => ChangesError::Failed(problem),
        }
    }
}

/// One file of a diff's list: its modes before and after, its status, and its paths.
struct Raw {
    old_mode: u32,
    new_mode: u32,
    status: u8,
    path: Vec<u8>,
    old_path: Option<Vec<u8>>,
}

/// The next field of a list whose fields end in a null, without it; none at its end.
fn field(output: &mut dyn BufRead) -> Result<Option<Vec<u8>>, Unread> {
    let mut field = Vec::new();
    if output.read_until(0, &mut field)? == 0 {
        return Ok(None);
    }
    if field.last() == Some(&0) {
        field.pop();
    }
    Ok(Some(field))
}

/// The files `--raw -z` lists, up to the empty field before the patch or the end: each is
/// `:old-mode new-mode old-id new-id status`, then its path, or the old and new paths of a rename
/// or copy.
fn raw_list(output: &mut dyn BufRead) -> Result<Vec<Raw>, Unread> {
    let broken = |what: &str| Unread::Mismatch(format!("a listed file without its {what}"));
    let mut list = Vec::new();
    while let Some(meta) = field(output)? {
        if meta.is_empty() {
            break;
        }
        let meta = String::from_utf8_lossy(&meta);
        let parts: Vec<&str> = meta.trim_start_matches(':').split(' ').collect();
        let [old_mode, new_mode, _, _, status] = parts[..] else {
            return Err(broken("modes and status"));
        };
        let mode = |mode: &str| u32::from_str_radix(mode, 8).map_err(|_| broken("modes"));
        let status = *status.as_bytes().first().ok_or_else(|| broken("status"))?;
        let first = field(output)?.ok_or_else(|| broken("path"))?;
        let (path, old_path) = if matches!(status, b'R' | b'C') {
            (
                field(output)?.ok_or_else(|| broken("new path"))?,
                Some(first),
            )
        } else {
            (first, None)
        };
        list.push(Raw {
            old_mode: mode(old_mode)?,
            new_mode: mode(new_mode)?,
            status,
            path,
            old_path,
        });
    }
    Ok(list)
}

/// One file's part of a patch: what follows `diff --git ` on its first line, and its lines, as
/// many as are shown. Past [`LINE_LIMIT`] changed lines or [`TEXT_LIMIT`] of text, its lines are
/// let go and no more are kept: they are only counted.
struct Section {
    header: Vec<u8>,
    binary: bool,
    hunks: Vec<Hunk>,
    added: u32,
    removed: u32,
    /// How much text its hunks hold.
    text: usize,
    too_large: bool,
    /// Whether its first hunk has begun: what comes before says what the file is.
    in_hunk: bool,
}

impl Section {
    fn new(header: &[u8]) -> Self {
        Self {
            header: header.to_vec(),
            binary: false,
            hunks: Vec::new(),
            added: 0,
            removed: 0,
            text: 0,
            too_large: false,
            in_hunk: false,
        }
    }

    /// Takes the next line of its part of the patch, without its line ending, as far as it was
    /// kept of its `length`.
    fn take(&mut self, line: &[u8], length: usize) {
        if line.starts_with(b"@@") {
            self.in_hunk = true;
            self.keep(length);
            if !self.too_large {
                self.hunks.push(Hunk {
                    header: String::from_utf8_lossy(line).trim_end().to_owned(),
                    lines: Vec::new(),
                });
            }
            return;
        }
        if !self.in_hunk {
            // The lines before its first hunk say what it is.
            if line.starts_with(b"Binary files ") || line == b"GIT binary patch" {
                self.binary = true;
            }
            return;
        }
        let (kind, text) = match line.first() {
            Some(b'+') => (LineKind::Added, &line[1..]),
            Some(b'-') => (LineKind::Removed, &line[1..]),
            Some(b' ') => (LineKind::Context, &line[1..]),
            Some(b'\\') => (LineKind::NoNewline, &line[..0]),
            // An empty line of context, as `diff.suppressBlankEmpty` writes it.
            None => (LineKind::Context, line),
            // Not part of a hunk, such as a note on a path Git could not compare.
            Some(_) => return,
        };
        match kind {
            LineKind::Added => self.added = self.added.saturating_add(1),
            LineKind::Removed => self.removed = self.removed.saturating_add(1),
            LineKind::Context | LineKind::NoNewline => {}
        }
        self.keep(length.saturating_sub(line.len() - text.len()));
        if let Some(hunk) = self.hunks.last_mut().filter(|_| !self.too_large) {
            hunk.lines.push(ChangeLine {
                kind,
                text: String::from_utf8_lossy(text).into_owned(),
            });
        }
    }

    /// Counts `length` more bytes of text, and lets its lines go once there are too many to show.
    fn keep(&mut self, length: usize) {
        self.text = self.text.saturating_add(length);
        if !self.too_large
            && (self.text > TEXT_LIMIT || self.added.saturating_add(self.removed) > LINE_LIMIT)
        {
            self.too_large = true;
            self.hunks = Vec::new();
        }
    }
}

/// The parts of a patch, each starting at its `diff --git` line.
fn sections(output: &mut dyn BufRead) -> Result<Vec<Section>, Unread> {
    let mut sections: Vec<Section> = Vec::new();
    let mut line = Vec::new();
    while let Some(length) = next_line(output, &mut line)? {
        if let Some(header) = line.strip_prefix(b"diff --git ") {
            sections.push(Section::new(header));
        } else if let Some(section) = sections.last_mut() {
            section.take(&line, length);
        }
    }
    Ok(sections)
}

/// Reads the next line into `line`, without its line ending, keeping no more than is ever shown of
/// a line, and answers how long it was; none at the end.
fn next_line(output: &mut dyn BufRead, line: &mut Vec<u8>) -> io::Result<Option<usize>> {
    line.clear();
    let mut length = 0_usize;
    loop {
        let available = output.fill_buf()?;
        if available.is_empty() {
            return Ok((length > 0).then_some(length));
        }
        let (part, ended) = match available.iter().position(|byte| *byte == b'\n') {
            Some(end) => (&available[..end], true),
            None => (available, false),
        };
        let room = (TEXT_LIMIT + 1).saturating_sub(line.len());
        line.extend_from_slice(&part[..part.len().min(room)]);
        length = length.saturating_add(part.len());
        let used = part.len() + usize::from(ended);
        output.consume(used);
        if ended {
            if line.last() == Some(&b'\r') && line.len() == length {
                line.pop();
                length -= 1;
            }
            return Ok(Some(length));
        }
    }
}

/// The files of a diff's answer (see [`diff`]), each with the parts of the patch that are its own:
/// one, or two for a file whose type changed, which Git writes as its deletion and its creation.
fn changed_files(output: &mut dyn BufRead) -> Result<Vec<Found>, Unread> {
    let list = raw_list(output)?;
    let mut sections = sections(output)?.into_iter().peekable();
    let mut found = Vec::with_capacity(list.len());
    for raw in list {
        let header = header_of(&raw);
        let mut parts = Vec::new();
        while let Some(part) = sections.next_if(|section| section.header == header) {
            parts.push(part);
        }
        // A path in a merge conflict, compared with the index, has no patch.
        if parts.is_empty() && raw.status != b'U' {
            return Err(Unread::Mismatch(format!(
                "no patch for {}",
                display_path(&raw.path)
            )));
        }
        found.push(Found {
            file: file_of(&raw, parts),
            path: raw.path,
        });
    }
    match sections.next() {
        Some(extra) => Err(Unread::Mismatch(format!(
            "a patch for {} that was not listed",
            display_path(&extra.header)
        ))),
        None => Ok(found),
    }
}

/// What follows `diff --git ` on the first line of `raw`'s part of the patch.
fn header_of(raw: &Raw) -> Vec<u8> {
    let old = raw.old_path.as_ref().unwrap_or(&raw.path);
    let mut header = quoted(b"a/", old);
    header.push(b' ');
    header.extend(quoted(b"b/", &raw.path));
    header
}

/// `prefix` and `path` as Git writes a path in a patch with `core.quotePath` off: as they are,
/// unless the path has a quote, a backslash or a control character, which Git writes in quotes
/// with those characters escaped as C writes them.
fn quoted(prefix: &[u8], path: &[u8]) -> Vec<u8> {
    let plain = |byte: u8| byte != b'"' && byte != b'\\' && byte >= 0x20 && byte != 0x7f;
    let mut out = Vec::with_capacity(prefix.len() + path.len() + 2);
    if prefix.iter().chain(path).copied().all(plain) {
        out.extend_from_slice(prefix);
        out.extend_from_slice(path);
        return out;
    }
    out.push(b'"');
    for &byte in prefix.iter().chain(path) {
        match byte {
            0x07 => out.extend_from_slice(b"\\a"),
            0x08 => out.extend_from_slice(b"\\b"),
            b'\t' => out.extend_from_slice(b"\\t"),
            b'\n' => out.extend_from_slice(b"\\n"),
            0x0b => out.extend_from_slice(b"\\v"),
            0x0c => out.extend_from_slice(b"\\f"),
            b'\r' => out.extend_from_slice(b"\\r"),
            b'"' => out.extend_from_slice(b"\\\""),
            b'\\' => out.extend_from_slice(b"\\\\"),
            byte if plain(byte) => out.push(byte),
            byte => out.extend_from_slice(format!("\\{byte:03o}").as_bytes()),
        }
    }
    out.push(b'"');
    out
}

/// What a mode says a path is.
const fn entry_type(mode: u32) -> EntryType {
    match mode & 0o170_000 {
        0o120_000 => EntryType::SymbolicLink,
        0o160_000 => EntryType::Submodule,
        _ => EntryType::File,
    }
}

/// The changed file `raw` lists, with the lines of its `parts` of the patch.
fn file_of(raw: &Raw, parts: Vec<Section>) -> ChangedFile {
    let kind = match raw.status {
        b'A' | b'C' => ChangeKind::Created,
        b'D' => ChangeKind::Deleted,
        b'R' => ChangeKind::Renamed,
        _ => ChangeKind::Modified,
    };
    // A path that is not there on one side has the mode 0.
    let both = raw.old_mode != 0 && raw.new_mode != 0;
    let (from, to) = (entry_type(raw.old_mode), entry_type(raw.new_mode));
    let note = if both && from != to {
        Some(ChangeNote::TypeChanged { from, to })
    } else if both && from == EntryType::File && (raw.old_mode ^ raw.new_mode) & 0o111 != 0 {
        Some(ChangeNote::Executable {
            now: raw.new_mode & 0o111 != 0,
        })
    } else {
        None
    };
    let (mut added, mut removed, mut binary, mut too_large) = (0_u32, 0_u32, false, false);
    let mut hunks = Vec::new();
    for part in parts {
        added = added.saturating_add(part.added);
        removed = removed.saturating_add(part.removed);
        binary |= part.binary;
        too_large |= part.too_large;
        hunks.extend(part.hunks);
    }
    let body = if binary {
        ChangeBody::Binary
    } else if too_large || added.saturating_add(removed) > LINE_LIMIT {
        ChangeBody::TooLarge
    } else {
        ChangeBody::Lines { hunks }
    };
    let (added, removed) = if binary { (0, 0) } else { (added, removed) };
    ChangedFile {
        path: display_path(&raw.path),
        old_path: raw.old_path.as_deref().map(display_path),
        kind,
        added: Some(added),
        removed,
        body,
        note,
        staged_only: false,
    }
}

/// A path as Git writes it, as Changes shows it: its text, with each byte that is not part of
/// UTF-8 written `\xFF`.
fn display_path(path: &[u8]) -> String {
    let mut shown = String::with_capacity(path.len());
    for chunk in path.utf8_chunks() {
        shown.push_str(chunk.valid());
        for byte in chunk.invalid() {
            let _ = write!(shown, "\\x{byte:02X}");
        }
    }
    shown
}

/// A path as Git writes it, as the system names it. On Linux a name is any bytes; Git for Windows
/// writes names in UTF-8.
#[cfg(unix)]
fn native_path(path: &[u8]) -> PathBuf {
    use std::os::unix::ffi::OsStrExt;
    PathBuf::from(std::ffi::OsStr::from_bytes(path))
}

#[cfg(not(unix))]
fn native_path(path: &[u8]) -> PathBuf {
    PathBuf::from(String::from_utf8_lossy(path).into_owned())
}

/// How many bytes Git looks at for a null to call a file binary.
const BINARY_SNIFF: usize = 8_000;
/// A file Git does not track that is larger than this is too large, without being read whole.
const READ_LIMIT: u64 = 8 * 1024 * 1024;

/// A file Git does not track, read by Arden Code: all its lines are added. A symbolic link shows
/// where it points, as Git would, and is never followed. None for a file gone since Git listed it.
fn created(folder: &Path, path: &[u8]) -> Option<ChangedFile> {
    let file = folder.join(native_path(path));
    let unreadable = |error: io::Error| {
        (
            ChangeBody::Unreadable {
                cause: error.to_string(),
            },
            Some(0),
        )
    };
    let (body, added) = match std::fs::symlink_metadata(&file) {
        Ok(metadata) if metadata.file_type().is_symlink() => match std::fs::read_link(&file) {
            Ok(target) => (
                added_lines(vec![target.to_string_lossy().replace('\\', "/")]),
                Some(1),
            ),
            Err(error) => unreadable(error),
        },
        Ok(metadata) if metadata.is_file() && metadata.len() <= READ_LIMIT => {
            match std::fs::read(&file) {
                Ok(bytes) => {
                    let (body, added) = body_of_new(&bytes);
                    (body, Some(added))
                }
                Err(error) => unreadable(error),
            }
        }
        // Only its start is read, as Git looks at it, to say whether it is binary.
        Ok(metadata) if metadata.is_file() => match start_of(&file) {
            Ok(start) if start.contains(&0) => (ChangeBody::Binary, Some(0)),
            Ok(_) => (ChangeBody::TooLarge, None),
            Err(error) => unreadable(error),
        },
        Ok(_) => unreadable(io::Error::other("not a file")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return None,
        Err(error) => unreadable(error),
    };
    Some(ChangedFile {
        path: display_path(path),
        old_path: None,
        kind: ChangeKind::Created,
        added,
        removed: 0,
        body,
        note: None,
        staged_only: false,
    })
}

/// What a new file with `bytes` shows, with how many lines it adds. A last line without a newline
/// at its end says so, as Git would.
fn body_of_new(bytes: &[u8]) -> (ChangeBody, u32) {
    if bytes[..bytes.len().min(BINARY_SNIFF)].contains(&0) {
        return (ChangeBody::Binary, 0);
    }
    let text = String::from_utf8_lossy(bytes);
    let added = u32::try_from(text.lines().count()).unwrap_or(u32::MAX);
    let mut body = new_text(&text);
    if let ChangeBody::Lines { hunks } = &mut body
        && let Some(hunk) = hunks.last_mut()
        && !bytes.ends_with(b"\n")
    {
        hunk.lines.push(ChangeLine {
            kind: LineKind::NoNewline,
            text: String::new(),
        });
    }
    (body, added)
}

/// The line Git writes above a hunk, from where it starts and how many lines it spans in the old
/// file and the new: a span of one line is written as its start alone.
pub(crate) fn hunk_header(old: (u64, u64), new: (u64, u64)) -> String {
    let range = |(start, count): (u64, u64)| {
        if count == 1 {
            start.to_string()
        } else {
            format!("{start},{count}")
        }
    };
    format!("@@ -{} +{} @@", range(old), range(new))
}

/// What a new file of `text` shows: all its lines, added, or that there are too many. A file
/// Claude creates opens to the same (ADR 0073).
pub(crate) fn new_text(text: &str) -> ChangeBody {
    let lines: Vec<String> = text.lines().map(str::to_owned).collect();
    if lines.len() > LINE_LIMIT as usize {
        return ChangeBody::TooLarge;
    }
    added_lines(lines)
}

/// One hunk adding `lines`, with the line Git writes for it; none for an empty file.
fn added_lines(lines: Vec<String>) -> ChangeBody {
    if lines.is_empty() {
        return ChangeBody::Lines { hunks: Vec::new() };
    }
    let count = u64::try_from(lines.len()).unwrap_or(u64::MAX);
    ChangeBody::Lines {
        hunks: vec![Hunk {
            header: hunk_header((0, 0), (1, count)),
            lines: lines
                .into_iter()
                .map(|text| ChangeLine {
                    kind: LineKind::Added,
                    text,
                })
                .collect(),
        }],
    }
}

/// The first bytes of a file, as many as Git looks at to say whether it is binary.
fn start_of(file: &Path) -> io::Result<Vec<u8>> {
    use std::io::Read;
    let mut start = Vec::with_capacity(BINARY_SNIFF);
    std::fs::File::open(file)?
        .take(BINARY_SNIFF as u64)
        .read_to_end(&mut start)?;
    Ok(start)
}

/// Variables that would point `git` at another repository than the folder's.
const LOCATING_VARIABLES: &[&str] = &[
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_COMMON_DIR",
    "GIT_NAMESPACE",
    "GIT_CEILING_DIRECTORIES",
    "GIT_DISCOVERY_ACROSS_FILESYSTEM",
    "GIT_EXTERNAL_DIFF",
    "GIT_CONFIG_PARAMETERS",
    "GIT_CONFIG_COUNT",
];

/// A line as a patch writes it, marked `+` added, `-` removed or a space for context, without its
/// mark. None for anything else, such as "\ No newline at end of file".
pub(crate) fn marked_line(line: &str) -> Option<ChangeLine> {
    let kind = match line.as_bytes().first()? {
        b'+' => LineKind::Added,
        b'-' => LineKind::Removed,
        b' ' => LineKind::Context,
        _ => return None,
    };
    Some(ChangeLine {
        kind,
        text: line[1..].to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::process::Command;

    use super::*;

    /// Runs `git` in `folder` for a test's setup, as a person would.
    fn git(folder: &Path, args: &[&str]) {
        let status = Command::new("git")
            .args(["-c", "user.name=Test", "-c", "user.email=test@example.com"])
            .args(["-c", "commit.gpgsign=false", "-c", "core.autocrlf=false"])
            .args(args)
            .current_dir(folder)
            .status()
            .expect("git runs");
        assert!(status.success(), "git {args:?}");
    }

    fn write(folder: &Path, path: &str, text: &str) {
        let file = folder.join(path);
        std::fs::create_dir_all(file.parent().expect("a parent")).expect("folders");
        std::fs::write(file, text).expect("a file");
    }

    /// A repository whose first commit holds `files`.
    fn repository(files: &[(&str, &str)]) -> tempfile::TempDir {
        let folder = tempfile::tempdir().expect("a folder");
        git(folder.path(), &["init", "-q", "-b", "main"]);
        for (path, text) in files {
            write(folder.path(), path, text);
        }
        if !files.is_empty() {
            git(folder.path(), &["add", "-A"]);
            git(folder.path(), &["commit", "-q", "-m", "first"]);
        }
        folder
    }

    struct Reader {
        changes: GitChanges,
        _logs: tempfile::TempDir,
    }

    fn reader() -> Reader {
        let logs = tempfile::tempdir().expect("a folder");
        let supervisor = Supervisor::new(logs.path().join("agents")).expect("a supervisor");
        Reader {
            changes: GitChanges::new(Arc::new(supervisor)),
            _logs: logs,
        }
    }

    fn files(changes: Changes) -> Vec<ChangedFile> {
        match changes {
            Changes::Files { files } => files,
            other => panic!("expected files, got {other:?}"),
        }
    }

    fn line(kind: LineKind, text: &str) -> ChangeLine {
        ChangeLine {
            kind,
            text: text.to_owned(),
        }
    }

    #[test]
    fn a_modified_file_shows_its_changed_lines_and_how_many() {
        let project = repository(&[("notes.txt", "one\ntwo\nthree\n")]);
        write(project.path(), "notes.txt", "one\n2\nthree\nfour\n");

        let changed = files(reader().changes.read(project.path()).expect("changes"));

        assert_eq!(
            changed,
            vec![ChangedFile {
                path: "notes.txt".to_owned(),
                old_path: None,
                kind: ChangeKind::Modified,
                added: Some(2),
                removed: 1,
                body: ChangeBody::Lines {
                    hunks: vec![Hunk {
                        header: "@@ -1,3 +1,4 @@".to_owned(),
                        lines: vec![
                            line(LineKind::Context, "one"),
                            line(LineKind::Removed, "two"),
                            line(LineKind::Added, "2"),
                            line(LineKind::Context, "three"),
                            line(LineKind::Added, "four"),
                        ],
                    }],
                },
                note: None,
                staged_only: false,
            }]
        );
    }

    fn summary(changed: &[ChangedFile]) -> Vec<(ChangeKind, &str, Option<&str>, u32, u32)> {
        changed
            .iter()
            .map(|file| {
                (
                    file.kind,
                    file.path.as_str(),
                    file.old_path.as_deref(),
                    file.added.expect("counted"),
                    file.removed,
                )
            })
            .collect()
    }

    #[test]
    fn files_git_does_not_track_are_created_unless_ignored() {
        let project = repository(&[(".gitignore", "build/\n")]);
        write(project.path(), "src/new.rs", "fn main() {}\n// done\n");
        write(project.path(), "build/out.txt", "ignored\n");

        let changed = files(reader().changes.read(project.path()).expect("changes"));

        assert_eq!(
            summary(&changed),
            vec![(ChangeKind::Created, "src/new.rs", None, 2, 0)]
        );
        assert_eq!(
            changed[0].body,
            ChangeBody::Lines {
                hunks: vec![Hunk {
                    header: "@@ -0,0 +1,2 @@".to_owned(),
                    lines: vec![
                        line(LineKind::Added, "fn main() {}"),
                        line(LineKind::Added, "// done"),
                    ],
                }],
            }
        );
    }

    #[test]
    fn staged_unstaged_deleted_and_renamed_files_show_together_by_path() {
        let long = "a\nb\nc\nd\ne\nf\ng\nh\n";
        let project = repository(&[("gone.txt", "bye\n"), ("old.txt", long), ("z.txt", "z\n")]);
        git(project.path(), &["rm", "-q", "gone.txt"]);
        git(project.path(), &["mv", "old.txt", "new.txt"]);
        write(project.path(), "staged.txt", "s\n");
        git(project.path(), &["add", "staged.txt"]);
        write(project.path(), "z.txt", "zz\n");

        let changed = files(reader().changes.read(project.path()).expect("changes"));

        assert_eq!(
            summary(&changed),
            vec![
                (ChangeKind::Deleted, "gone.txt", None, 0, 1),
                (ChangeKind::Renamed, "new.txt", Some("old.txt"), 0, 0),
                (ChangeKind::Created, "staged.txt", None, 1, 0),
                (ChangeKind::Modified, "z.txt", None, 1, 1),
            ]
        );
    }

    #[test]
    fn binary_files_and_files_with_too_many_changed_lines_say_so() {
        let many: String = (0..=LINE_LIMIT).map(|n| n.to_string() + "\n").collect();
        let project = repository(&[("logo.bin", "\0one"), ("big.txt", "start\n")]);
        std::fs::write(project.path().join("logo.bin"), b"\0two").expect("a file");
        std::fs::write(project.path().join("new.bin"), b"PK\0\x03").expect("a file");
        write(project.path(), "big.txt", &many);
        write(project.path(), "huge.txt", &many);

        let changed = files(reader().changes.read(project.path()).expect("changes"));

        let bodies: Vec<(&str, &ChangeBody, Option<u32>)> = changed
            .iter()
            .map(|file| (file.path.as_str(), &file.body, file.added))
            .collect();
        assert_eq!(
            bodies,
            vec![
                ("big.txt", &ChangeBody::TooLarge, Some(LINE_LIMIT + 1)),
                ("huge.txt", &ChangeBody::TooLarge, Some(LINE_LIMIT + 1)),
                ("logo.bin", &ChangeBody::Binary, Some(0)),
                ("new.bin", &ChangeBody::Binary, Some(0)),
            ]
        );
    }

    #[test]
    fn a_changed_line_too_long_to_show_is_too_large_and_still_counted() {
        let project = repository(&[("min.js", "a\n")]);
        let long = "x".repeat(2 * TEXT_LIMIT);
        write(project.path(), "min.js", &format!("{long}\n"));

        let changed = files(reader().changes.read(project.path()).expect("changes"));

        assert_eq!(
            summary(&changed),
            vec![(ChangeKind::Modified, "min.js", None, 1, 1)]
        );
        assert_eq!(changed[0].body, ChangeBody::TooLarge);
    }

    #[test]
    fn a_new_file_too_large_to_read_is_not_read_through_to_count_its_lines() {
        let project = repository(&[("a.txt", "a\n")]);
        let big = usize::try_from(READ_LIMIT).expect("a size") + 1;
        write(project.path(), "big.log", &"line\n".repeat(big / 5 + 1));
        let mut binary = vec![0_u8; 16];
        binary.resize(big, b'x');
        std::fs::write(project.path().join("big.bin"), binary).expect("a file");

        let changed = files(reader().changes.read(project.path()).expect("changes"));

        let bodies: Vec<(&str, &ChangeBody, Option<u32>)> = changed
            .iter()
            .map(|file| (file.path.as_str(), &file.body, file.added))
            .collect();
        assert_eq!(
            bodies,
            vec![
                ("big.bin", &ChangeBody::Binary, Some(0)),
                ("big.log", &ChangeBody::TooLarge, None),
            ]
        );
    }

    #[test]
    fn a_project_inside_a_bigger_repository_shows_only_its_folder() {
        let repository = repository(&[("app/main.rs", "a\n"), ("other/lib.rs", "b\n")]);
        write(repository.path(), "app/main.rs", "aa\n");
        write(repository.path(), "app/new.rs", "n\n");
        write(repository.path(), "other/lib.rs", "bb\n");
        write(repository.path(), "outside.txt", "o\n");

        let changed = files(
            reader()
                .changes
                .read(&repository.path().join("app"))
                .expect("changes"),
        );

        assert_eq!(
            summary(&changed),
            vec![
                (ChangeKind::Modified, "main.rs", None, 1, 1),
                (ChangeKind::Created, "new.rs", None, 1, 0),
            ]
        );
    }

    #[test]
    fn in_a_repository_with_no_commits_every_file_is_created() {
        let project = repository(&[]);
        write(project.path(), "staged.txt", "s\n");
        git(project.path(), &["add", "staged.txt"]);
        write(project.path(), "loose.txt", "l\n");

        let changed = files(reader().changes.read(project.path()).expect("changes"));

        assert_eq!(
            summary(&changed),
            vec![
                (ChangeKind::Created, "loose.txt", None, 1, 0),
                (ChangeKind::Created, "staged.txt", None, 1, 0),
            ]
        );
    }

    #[test]
    fn a_file_in_a_merge_conflict_shows_as_changed() {
        let project = repository(&[("a.txt", "base\n"), ("b.txt", "b\n")]);
        git(project.path(), &["checkout", "-q", "-b", "other"]);
        write(project.path(), "a.txt", "theirs\n");
        git(project.path(), &["commit", "-q", "-am", "theirs"]);
        git(project.path(), &["checkout", "-q", "main"]);
        write(project.path(), "a.txt", "ours\n");
        git(project.path(), &["commit", "-q", "-am", "ours"]);
        let merged = Command::new("git")
            .args(["-c", "user.name=Test", "-c", "user.email=test@example.com"])
            .args(["merge", "-q", "other"])
            .current_dir(project.path())
            .output()
            .expect("git runs");
        assert!(!merged.status.success(), "the merge conflicts");
        write(project.path(), "b.txt", "bb\n");

        let changed = files(reader().changes.read(project.path()).expect("changes"));

        let paths: Vec<(ChangeKind, &str)> = changed
            .iter()
            .map(|file| (file.kind, file.path.as_str()))
            .collect();
        assert_eq!(
            paths,
            vec![
                (ChangeKind::Modified, "a.txt"),
                (ChangeKind::Modified, "b.txt")
            ]
        );
        assert!(
            matches!(&changed[0].body, ChangeBody::Lines { hunks } if !hunks.is_empty()),
            "the conflict's lines show"
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_file_that_becomes_a_symbolic_link_and_back_is_one_change_each_way() {
        let project = repository(&[("file.txt", "text\n"), ("link", "")]);
        std::fs::remove_file(project.path().join("link")).expect("removed");
        std::os::unix::fs::symlink("file.txt", project.path().join("link")).expect("a link");
        git(project.path(), &["commit", "-q", "-am", "a link"]);
        std::fs::remove_file(project.path().join("file.txt")).expect("removed");
        std::os::unix::fs::symlink("elsewhere", project.path().join("file.txt")).expect("a link");
        std::fs::remove_file(project.path().join("link")).expect("removed");
        write(project.path(), "link", "now a file\n");

        let changed = files(reader().changes.read(project.path()).expect("changes"));

        assert_eq!(
            summary(&changed),
            vec![
                (ChangeKind::Modified, "file.txt", None, 1, 1),
                (ChangeKind::Modified, "link", None, 1, 1),
            ]
        );
        assert_eq!(
            changed[0].note,
            Some(ChangeNote::TypeChanged {
                from: EntryType::File,
                to: EntryType::SymbolicLink
            })
        );
        assert_eq!(
            changed[1].note,
            Some(ChangeNote::TypeChanged {
                from: EntryType::SymbolicLink,
                to: EntryType::File
            })
        );
        let ChangeBody::Lines { hunks } = &changed[0].body else {
            panic!("lines, got {:?}", changed[0].body);
        };
        let lines: Vec<(LineKind, &str)> = hunks
            .iter()
            .flat_map(|hunk| &hunk.lines)
            .map(|line| (line.kind, line.text.as_str()))
            .collect();
        assert_eq!(
            lines,
            vec![
                (LineKind::Removed, "text"),
                (LineKind::Added, "elsewhere"),
                (LineKind::NoNewline, ""),
            ]
        );
    }

    #[test]
    fn a_staged_change_undone_in_the_folder_shows_as_staged_only() {
        let project = repository(&[("a.txt", "one\n"), ("b.txt", "b\n")]);
        write(project.path(), "a.txt", "two\n");
        write(project.path(), "new.txt", "new\n");
        git(project.path(), &["add", "a.txt", "new.txt"]);
        write(project.path(), "a.txt", "one\n");
        std::fs::remove_file(project.path().join("new.txt")).expect("removed");
        write(project.path(), "b.txt", "bb\n");

        let changed = files(reader().changes.read(project.path()).expect("changes"));

        let shown: Vec<(ChangeKind, &str, bool, u32, u32)> = changed
            .iter()
            .map(|file| {
                let path = file.path.as_str();
                let added = file.added.expect("counted");
                (file.kind, path, file.staged_only, added, file.removed)
            })
            .collect();
        assert_eq!(
            shown,
            vec![
                (ChangeKind::Modified, "a.txt", true, 1, 1),
                (ChangeKind::Modified, "b.txt", false, 1, 1),
                (ChangeKind::Created, "new.txt", true, 1, 0),
            ]
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_name_that_is_not_utf8_keeps_its_bytes_and_shows_them_escaped() {
        use std::os::unix::ffi::OsStrExt;
        let project = repository(&[("tracked.txt", "t\n")]);
        let name = |bytes: &[u8]| project.path().join(std::ffi::OsStr::from_bytes(bytes));
        std::fs::write(name(b"old\xff.txt"), "o\n").expect("a file");
        git(project.path(), &["add", "-A"]);
        git(project.path(), &["commit", "-q", "-m", "a name"]);
        std::fs::write(name(b"old\xff.txt"), "o\noo\n").expect("a file");
        std::fs::write(name(b"new\xfe.txt"), "one\ntwo\n").expect("a file");
        std::fs::write(name(b"we\"ird\tname"), "w\n").expect("a file");
        git(project.path(), &["add", "we\"ird\tname"]);

        let changed = files(reader().changes.read(project.path()).expect("changes"));

        assert_eq!(
            summary(&changed),
            vec![
                (ChangeKind::Created, "new\\xFE.txt", None, 2, 0),
                (ChangeKind::Modified, "old\\xFF.txt", None, 1, 0),
                (ChangeKind::Created, "we\"ird\tname", None, 1, 0),
            ]
        );
    }

    #[test]
    fn a_repository_git_cannot_open_is_an_error_not_a_folder_outside_one() {
        let folder = tempfile::tempdir().expect("a folder");
        write(folder.path(), ".git", "gitdir: ./nowhere\n");
        write(folder.path(), "a.txt", "a\n");

        let error = reader().changes.read(folder.path()).expect_err("an error");

        assert!(
            matches!(&error, ChangesError::Failed(message) if message.contains(".git")),
            "{error:?}"
        );
    }

    #[test]
    fn a_submodule_shows_the_commits_it_moved_between_whatever_git_is_set_to_show() {
        let inner = repository(&[("s.txt", "s\n")]);
        let project = repository(&[("a.txt", "a\n")]);
        let added = Command::new("git")
            .args(["-c", "protocol.file.allow=always", "submodule", "add", "-q"])
            .arg(inner.path())
            .arg("sub")
            .current_dir(project.path())
            .status()
            .expect("git runs");
        assert!(added.success());
        git(project.path(), &["commit", "-q", "-m", "a submodule"]);
        let sub = project.path().join("sub");
        write(&sub, "s.txt", "s2\n");
        git(&sub, &["commit", "-q", "-am", "moved"]);
        write(project.path(), "a.txt", "aa\n");

        for format in ["log", "short", "diff"] {
            git(project.path(), &["config", "diff.submodule", format]);

            let changed = files(reader().changes.read(project.path()).expect("changes"));

            assert_eq!(
                summary(&changed),
                vec![
                    (ChangeKind::Modified, "a.txt", None, 1, 1),
                    (ChangeKind::Modified, "sub", None, 1, 1),
                ],
                "diff.submodule={format}"
            );
            let ChangeBody::Lines { hunks } = &changed[1].body else {
                panic!("lines, got {:?}", changed[1].body);
            };
            assert!(hunks[0].lines[0].text.starts_with("Subproject commit "));
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_file_that_only_became_runnable_says_so_with_no_lines() {
        use std::os::unix::fs::PermissionsExt;
        let project = repository(&[("run.sh", "echo hi\n")]);
        let script = project.path().join("run.sh");
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).expect("mode");

        let changed = files(reader().changes.read(project.path()).expect("changes"));

        assert_eq!(
            summary(&changed),
            vec![(ChangeKind::Modified, "run.sh", None, 0, 0)]
        );
        assert_eq!(changed[0].note, Some(ChangeNote::Executable { now: true }));
        assert_eq!(changed[0].body, ChangeBody::Lines { hunks: Vec::new() });
    }

    #[cfg(unix)]
    #[test]
    fn a_new_file_that_cannot_be_read_says_why_instead_of_being_binary() {
        use std::os::unix::fs::PermissionsExt;
        let project = repository(&[("a.txt", "a\n")]);
        write(project.path(), "secret.txt", "text\n");
        let secret = project.path().join("secret.txt");
        std::fs::set_permissions(&secret, std::fs::Permissions::from_mode(0o000)).expect("mode");
        if std::fs::read(&secret).is_ok() {
            // Run with the power to read anything, as root is.
            return;
        }

        let changed = files(reader().changes.read(project.path()).expect("changes"));

        assert!(
            matches!(&changed[0].body, ChangeBody::Unreadable { cause } if !cause.is_empty()),
            "{:?}",
            changed[0].body
        );
    }

    #[test]
    fn a_last_line_that_gains_or_loses_its_newline_says_so() {
        let project = repository(&[("gains.txt", "one\ntwo"), ("loses.txt", "one\ntwo\n")]);
        write(project.path(), "gains.txt", "one\ntwo\n");
        write(project.path(), "loses.txt", "one\ntwo");
        write(project.path(), "new.txt", "no end");

        let changed = files(reader().changes.read(project.path()).expect("changes"));

        let lines = |file: &ChangedFile| -> Vec<(LineKind, String)> {
            let ChangeBody::Lines { hunks } = &file.body else {
                panic!("lines, got {:?}", file.body);
            };
            hunks
                .iter()
                .flat_map(|hunk| &hunk.lines)
                .map(|line| (line.kind, line.text.clone()))
                .collect()
        };
        let line = |kind, text: &str| (kind, text.to_owned());
        assert_eq!(
            lines(&changed[0]),
            vec![
                line(LineKind::Context, "one"),
                line(LineKind::Removed, "two"),
                line(LineKind::NoNewline, ""),
                line(LineKind::Added, "two"),
            ]
        );
        assert_eq!(
            lines(&changed[1]),
            vec![
                line(LineKind::Context, "one"),
                line(LineKind::Removed, "two"),
                line(LineKind::Added, "two"),
                line(LineKind::NoNewline, ""),
            ]
        );
        assert_eq!(
            lines(&changed[2]),
            vec![
                line(LineKind::Added, "no end"),
                line(LineKind::NoNewline, "")
            ]
        );
        assert_eq!((changed[0].added, changed[0].removed), (Some(1), 1));
    }

    /// A stand-in `git` in a folder of its own, running `script` for a diff and answering as Git
    /// does to everything else, for Changes to find instead of the person's.
    #[cfg(unix)]
    fn stand_in_git(script: &str) -> (GitChanges, tempfile::TempDir) {
        use std::os::unix::fs::PermissionsExt;
        let folder = tempfile::tempdir().expect("a folder");
        let git = folder.path().join("git");
        let stand_in = format!(
            "#!/bin/sh\n\
             case \"$*\" in\n\
             *--is-inside-work-tree*) printf 'true\\nsha1\\n' ;;\n\
             *--verify*) ;;\n\
             *--patch-with-raw*) {script} ;;\n\
             *) ;;\n\
             esac\n"
        );
        std::fs::write(&git, stand_in).expect("the stand-in");
        std::fs::set_permissions(&git, std::fs::Permissions::from_mode(0o755)).expect("mode");
        let logs = folder.path().join("logs");
        let supervisor = Supervisor::new(logs).expect("a supervisor");
        let changes = GitChanges::with_search_path(Arc::new(supervisor), folder.path().into());
        (changes, folder)
    }

    #[cfg(unix)]
    #[test]
    fn a_patch_that_does_not_match_its_files_is_read_again_once_then_given_up() {
        let project = tempfile::tempdir().expect("a folder");
        let listed = r":100644 100644 1 2 M\0a.txt\0\0";
        let wrong = "diff --git a/b.txt b/b.txt\n@@ -1 +1 @@\n-b\n+c\n";
        let right = "diff --git a/a.txt b/a.txt\n@@ -1 +1 @@\n-a\n+c\n";
        // Wrong the first time, as if Git had been answering while the file changed.
        let (changes, _git) = stand_in_git(&format!(
            "if [ -e read ]; then printf '{listed}{right}'; \
             else touch read; printf '{listed}{wrong}'; fi"
        ));

        let read = files(changes.read(project.path()).expect("changes"));

        assert_eq!(
            summary(&read),
            vec![(ChangeKind::Modified, "a.txt", None, 1, 1)]
        );

        let (always_wrong, _git) = stand_in_git(&format!("printf '{listed}{wrong}'"));
        let error = always_wrong.read(project.path()).expect_err("an error");
        assert!(
            matches!(&error, ChangesError::Failed(message) if message.contains("a.txt")),
            "{error:?}"
        );
    }

    #[test]
    fn nothing_changed_is_no_files() {
        let project = repository(&[("a.txt", "a\n")]);

        let changes = reader().changes.read(project.path()).expect("changes");

        assert_eq!(changes, Changes::Files { files: Vec::new() });
    }

    #[test]
    fn a_folder_outside_any_repository_is_not_a_repository() {
        let folder = tempfile::tempdir().expect("a folder");
        write(folder.path(), "a.txt", "a\n");

        let changes = reader().changes.read(folder.path()).expect("changes");

        assert_eq!(changes, Changes::NotARepository);
    }

    #[test]
    fn programs_a_repository_configures_for_git_to_run_do_not_run() {
        let project = repository(&[("a.txt", "a\n"), (".gitattributes", "*.txt diff=shown\n")]);
        let marks = tempfile::tempdir().expect("a folder");
        let mark = |name: &str| marks.path().join(name).to_string_lossy().replace('\\', "/");
        for (key, name) in [
            ("core.fsmonitor", "fsmonitor"),
            ("diff.external", "external"),
            ("diff.shown.textconv", "textconv"),
        ] {
            git(
                project.path(),
                &["config", key, &format!("echo ran > \"{}\" #", mark(name))],
            );
        }
        write(project.path(), "a.txt", "b\n");
        let ran = |name: &str| Path::new(&mark(name)).exists();
        // The repository is armed: a person's own `git diff` runs them.
        git(project.path(), &["diff", "HEAD"]);
        assert!(ran("external"), "git diff runs the external diff tool");
        for name in ["fsmonitor", "external", "textconv"] {
            let _ = std::fs::remove_file(mark(name));
        }

        let changed = files(reader().changes.read(project.path()).expect("changes"));

        assert_eq!(changed.len(), 1);
        for name in ["fsmonitor", "external", "textconv"] {
            assert!(!ran(name), "{name} ran");
        }
    }

    #[test]
    fn without_git_there_is_nothing_to_read() {
        let project = repository(&[("a.txt", "a\n")]);
        let empty = tempfile::tempdir().expect("a folder");
        let logs = tempfile::tempdir().expect("a folder");
        let supervisor = Supervisor::new(logs.path().join("agents")).expect("a supervisor");
        let changes =
            GitChanges::with_search_path(Arc::new(supervisor), empty.path().as_os_str().into());

        assert_eq!(
            changes.read(project.path()).expect("changes"),
            Changes::GitMissing {
                install_url: "https://git-scm.com/downloads".to_owned()
            }
        );
    }
}
