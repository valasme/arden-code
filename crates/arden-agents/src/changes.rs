//! Changes: a project folder's uncommitted changes, as Git sees them (ADR 0070).
//!
//! Arden Code runs the person's own `git`, read-only, in the project's folder, and only in a
//! project the person trusts: a repository's own config can make Git run programs. Every `git`
//! runs with optional locks and the filesystem monitor off, and without external diff tools or
//! text conversion. Files Git does not track yet are read by Arden Code itself.

use std::ffi::OsString;
use std::path::Path;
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
    /// The path relative to the project's folder, with `/` between its parts.
    pub path: String,
    /// Where a renamed file was, relative to the project's folder.
    pub old_path: Option<String>,
    pub kind: ChangeKind,
    pub added: u32,
    pub removed: u32,
    pub body: ChangeBody,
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

/// What a changed file shows when it is opened.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", tag = "body")]
pub enum ChangeBody {
    /// Its changed lines, in hunks.
    Lines { hunks: Vec<Hunk> },
    /// A binary file, whose lines are not shown.
    Binary,
    /// More than [`LINE_LIMIT`] changed lines, which are not shown.
    TooLarge,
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
    /// Says why `git` could not run or failed.
    pub fn read(&self, folder: &Path) -> Result<Changes, ChangesError> {
        let Some(git) = self.git() else {
            return Ok(Changes::GitMissing {
                install_url: GIT_INSTALL_URL.to_owned(),
            });
        };
        let Ok(found) = self.run(&git, folder, LOCATE) else {
            return Ok(Changes::NotARepository);
        };
        if !found.lines().any(|line| line.trim() == "true") {
            return Ok(Changes::NotARepository);
        }
        let base = if self.run(&git, folder, LAST_COMMIT).is_ok() {
            "HEAD"
        } else if found.lines().any(|line| line.trim() == "sha256") {
            EMPTY_TREE_SHA256
        } else {
            EMPTY_TREE_SHA1
        };
        let statuses = self.run(&git, folder, &diff(base, DIFF_STATUSES))?;
        let patch = self.run(&git, folder, &diff(base, DIFF_PATCH))?;
        let untracked = self.run(&git, folder, UNTRACKED)?;
        let mut files = changed_files(&statuses, &patch)?;
        files.extend(
            untracked
                .split('\0')
                .filter(|path| !path.is_empty() && !path.ends_with('/'))
                .map(|path| created(folder, path)),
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

    /// Runs `git` with the hardening flags and `args` in `folder`, and answers its output.
    fn run(
        &self,
        git: &Resolved,
        folder: &Path,
        args: &[&'static str],
    ) -> Result<String, ChangesError> {
        let args: Vec<Arg> = HARDENING
            .iter()
            .chain(args)
            .map(|arg| Arg::Literal(arg))
            .collect();
        let done = self
            .supervisor
            .run_in("git", git, &args, folder, LOCATING_VARIABLES, PATIENCE)
            .map_err(|error| ChangesError::CouldNotRun(error.to_string()))?;
        if done.timed_out {
            return Err(ChangesError::CouldNotRun("git took too long".to_owned()));
        }
        if done.exit_code != Some(0) {
            return Err(ChangesError::Failed(done.errors.trim().to_owned()));
        }
        // Changes read from part of git's answer would be wrong changes.
        if let Some(problem) = done.capture.problem() {
            return Err(ChangesError::CouldNotRun(format!(
                "git's answer was not read whole: {problem}"
            )));
        }
        Ok(done.output)
    }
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

/// A diff against `base`, inside the folder with paths relative to it, renames found, and no
/// external diff tool or text conversion, then `rest`.
fn diff(base: &'static str, rest: &[&'static str]) -> Vec<&'static str> {
    let mut args = vec![
        "diff",
        base,
        "--relative",
        "-M",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
    ];
    args.extend_from_slice(rest);
    args
}

/// Each changed file's status and path, separated by nulls.
const DIFF_STATUSES: &[&str] = &["--name-status", "-z"];
/// Each changed file's lines, in the same order.
const DIFF_PATCH: &[&str] = &["--src-prefix=a/", "--dst-prefix=b/", "--unified=3"];

/// The files inside the folder that Git does not track and nothing ignores, relative to it.
const UNTRACKED: &[&str] = &["ls-files", "--others", "--exclude-standard", "-z"];

/// How many bytes Git looks at for a null to call a file binary.
const BINARY_SNIFF: usize = 8_000;
/// A file Git does not track that is larger than this is too large, without being read whole.
const READ_LIMIT: u64 = 8 * 1024 * 1024;

/// A file Git does not track, read by Arden Code: all its lines are added. A symbolic link shows
/// where it points, as Git would, and is never followed.
fn created(folder: &Path, path: &str) -> ChangedFile {
    let file = folder.join(path);
    let (body, added) = match std::fs::symlink_metadata(&file) {
        Ok(metadata) if metadata.file_type().is_symlink() => {
            let target = std::fs::read_link(&file)
                .map(|target| target.to_string_lossy().replace('\\', "/"))
                .unwrap_or_default();
            (added_lines(vec![target]), 1)
        }
        Ok(metadata) if metadata.is_file() && metadata.len() <= READ_LIMIT => {
            match std::fs::read(&file) {
                Ok(bytes) => body_of_new(&bytes),
                Err(_) => (ChangeBody::Binary, 0),
            }
        }
        Ok(metadata) if metadata.is_file() => (ChangeBody::TooLarge, lines_in(&file)),
        _ => (ChangeBody::Binary, 0),
    };
    ChangedFile {
        path: path.to_owned(),
        old_path: None,
        kind: ChangeKind::Created,
        added,
        removed: 0,
        body,
    }
}

/// What a new file with `bytes` shows, with how many lines it adds.
fn body_of_new(bytes: &[u8]) -> (ChangeBody, u32) {
    if bytes[..bytes.len().min(BINARY_SNIFF)].contains(&0) {
        return (ChangeBody::Binary, 0);
    }
    let text = String::from_utf8_lossy(bytes);
    let added = u32::try_from(text.lines().count()).unwrap_or(u32::MAX);
    (new_text(&text), added)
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

/// How many lines a large file has, counted as it is read.
fn lines_in(file: &Path) -> u32 {
    use std::io::Read;
    let Ok(mut reader) = std::fs::File::open(file) else {
        return 0;
    };
    let mut buffer = vec![0_u8; 64 * 1024];
    let (mut lines, mut last) = (0_u32, b'\n');
    while let Ok(read) = reader.read(&mut buffer) {
        if read == 0 {
            break;
        }
        let newlines = buffer[..read].split(|byte| *byte == b'\n').count() - 1;
        lines = lines.saturating_add(u32::try_from(newlines).unwrap_or(u32::MAX));
        last = buffer[read - 1];
    }
    if last == b'\n' {
        lines
    } else {
        lines.saturating_add(1)
    }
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

/// The files of `git diff --name-status -z`, each with its lines from the patch of the same diff,
/// which lists them in the same order.
fn changed_files(statuses: &str, patch: &str) -> Result<Vec<ChangedFile>, ChangesError> {
    let entries = statuses_of(statuses)?;
    let sections = sections_of(patch);
    if entries.len() != sections.len() {
        return Err(ChangesError::Failed(format!(
            "{} statuses but {} files in the patch",
            entries.len(),
            sections.len()
        )));
    }
    Ok(entries
        .into_iter()
        .zip(sections)
        .map(|((kind, path, old_path), section)| {
            let (body, added, removed) = body_of(&section);
            ChangedFile {
                path,
                old_path,
                kind,
                added,
                removed,
                body,
            }
        })
        .collect())
}

/// The entries of `--name-status -z`: a status, then the path, or the old and new paths of a
/// rename or copy.
fn statuses_of(output: &str) -> Result<Vec<(ChangeKind, String, Option<String>)>, ChangesError> {
    let mut fields = output.split('\0').filter(|field| !field.is_empty());
    let mut entries = Vec::new();
    let broken = || ChangesError::Failed("a status without its path".to_owned());
    while let Some(status) = fields.next() {
        let path = fields.next().ok_or_else(broken)?.to_owned();
        let entry = match status.as_bytes().first() {
            Some(b'A') => (ChangeKind::Created, path, None),
            Some(b'D') => (ChangeKind::Deleted, path, None),
            Some(b'R') => {
                let new = fields.next().ok_or_else(broken)?.to_owned();
                (ChangeKind::Renamed, new, Some(path))
            }
            Some(b'C') => {
                let new = fields.next().ok_or_else(broken)?.to_owned();
                (ChangeKind::Created, new, None)
            }
            _ => (ChangeKind::Modified, path, None),
        };
        entries.push(entry);
    }
    Ok(entries)
}

/// The patch split at each file's `diff --git` line.
fn sections_of(patch: &str) -> Vec<Vec<&str>> {
    let mut sections: Vec<Vec<&str>> = Vec::new();
    for line in patch.lines() {
        if line.starts_with("diff --git ") {
            sections.push(Vec::new());
        } else if let Some(section) = sections.last_mut() {
            section.push(line);
        }
    }
    sections
}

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

/// What a file's section of the patch shows, with the lines it adds and removes.
fn body_of(section: &[&str]) -> (ChangeBody, u32, u32) {
    if section
        .iter()
        .any(|line| line.starts_with("Binary files ") || *line == "GIT binary patch")
    {
        return (ChangeBody::Binary, 0, 0);
    }
    let mut hunks: Vec<Hunk> = Vec::new();
    let (mut added, mut removed) = (0_u32, 0_u32);
    for line in section {
        if line.starts_with("@@") {
            hunks.push(Hunk {
                header: line.trim_end().to_owned(),
                lines: Vec::new(),
            });
            continue;
        }
        let Some(hunk) = hunks.last_mut() else {
            continue;
        };
        if line.starts_with('\\') {
            continue;
        }
        let line = marked_line(line).unwrap_or_else(|| ChangeLine {
            kind: LineKind::Context,
            text: (*line).to_owned(),
        });
        match line.kind {
            LineKind::Added => added += 1,
            LineKind::Removed => removed += 1,
            LineKind::Context => {}
        }
        hunk.lines.push(line);
    }
    let body = if added + removed > LINE_LIMIT {
        ChangeBody::TooLarge
    } else {
        ChangeBody::Lines { hunks }
    };
    (body, added, removed)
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
                added: 2,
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
                    file.added,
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

        let bodies: Vec<(&str, &ChangeBody, u32)> = changed
            .iter()
            .map(|file| (file.path.as_str(), &file.body, file.added))
            .collect();
        assert_eq!(
            bodies,
            vec![
                ("big.txt", &ChangeBody::TooLarge, LINE_LIMIT + 1),
                ("huge.txt", &ChangeBody::TooLarge, LINE_LIMIT + 1),
                ("logo.bin", &ChangeBody::Binary, 0),
                ("new.bin", &ChangeBody::Binary, 0),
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
