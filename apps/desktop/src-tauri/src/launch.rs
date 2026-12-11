//! What the app was asked to do when it was started: at this time, open a folder as a project.
//!
//! The `arden-code` terminal command starts the app with `--open <folder>`. When the app is already
//! running, its single-instance mechanism hands those arguments to the running copy.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// Removes the `\\?\` prefix that `canonicalize` puts on a path.
fn plain(path: &Path) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    }
}

/// Why the folder the arguments asked for is not opened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NotOpened {
    /// `--open` came with no folder after it.
    NoFolderGiven,
    /// The folder is relative, and the folder it was named from is not known.
    NoWorkingFolder(PathBuf),
    /// Nothing is at that path.
    Missing(PathBuf),
    /// What is at that path is not a folder.
    NotAFolder(PathBuf),
    /// The folder cannot be reached, with why.
    Unreachable { folder: PathBuf, why: String },
    /// Its name is not Unicode text, which the sessions cannot keep.
    NotUnicode(PathBuf),
}

impl std::fmt::Display for NotOpened {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NoFolderGiven => write!(formatter, "--open came with no folder"),
            Self::NoWorkingFolder(folder) => write!(
                formatter,
                "{} is relative, and the folder it was named from is not known",
                folder.display()
            ),
            Self::Missing(folder) => write!(formatter, "{} does not exist", folder.display()),
            Self::NotAFolder(folder) => write!(formatter, "{} is not a folder", folder.display()),
            Self::Unreachable { folder, why } => {
                write!(formatter, "{} cannot be opened: {why}", folder.display())
            }
            Self::NotUnicode(folder) => write!(
                formatter,
                "the name of {} is not Unicode text",
                folder.display()
            ),
        }
    }
}

/// The folder to open: none when the arguments ask for none, and otherwise the folder, or why it
/// is not opened. A relative path is read from `working_dir`, the folder the copy that was started
/// second was started in.
///
/// # Errors
///
/// Returns why the folder asked for is not opened.
pub fn folder_to_open(
    arguments: &[OsString],
    working_dir: Option<&Path>,
) -> Result<Option<PathBuf>, NotOpened> {
    let Some(position) = arguments.iter().position(|argument| argument == "--open") else {
        return Ok(None);
    };
    let given = Path::new(
        arguments
            .get(position + 1)
            .ok_or(NotOpened::NoFolderGiven)?,
    );
    let full = if given.is_absolute() {
        given.to_path_buf()
    } else {
        working_dir
            .ok_or_else(|| NotOpened::NoWorkingFolder(given.to_path_buf()))?
            .join(given)
    };
    let folder = full.canonicalize().map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            NotOpened::Missing(full.clone())
        } else {
            NotOpened::Unreachable {
                folder: full.clone(),
                why: error.to_string(),
            }
        }
    })?;
    if !folder.is_dir() {
        return Err(NotOpened::NotAFolder(full));
    }
    if folder.to_str().is_none() {
        return Err(NotOpened::NotUnicode(folder));
    }
    Ok(Some(plain(&folder)))
}

/// The arguments without what they ask the app to do once, such as `--open <folder>`, for a start
/// that replaces this one: what was asked was done, and must not be done again.
pub fn without_requests(arguments: impl IntoIterator<Item = OsString>) -> Vec<OsString> {
    let mut kept = Vec::new();
    let mut arguments = arguments.into_iter();
    while let Some(argument) = arguments.next() {
        if argument == "--open" {
            arguments.next();
        } else {
            kept.push(argument);
        }
    }
    kept
}

/// The first of the arguments that is not Unicode text, if one is. The app cannot take such an
/// argument: the single-instance mechanism reads the arguments as text, and the sessions keep
/// folders as text.
#[must_use]
pub fn not_unicode(arguments: impl IntoIterator<Item = OsString>) -> Option<OsString> {
    arguments
        .into_iter()
        .find(|argument| argument.to_str().is_none())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn arguments(list: &[&str]) -> Vec<OsString> {
        list.iter().map(OsString::from).collect()
    }

    #[test]
    fn a_restart_is_not_asked_again_to_open_the_folder_the_first_start_was() {
        let kept = without_requests(arguments(&["--open", "/home/ada/app", "--verbose"]));

        assert_eq!(kept, arguments(&["--verbose"]));
    }

    #[test]
    fn arguments_that_ask_nothing_are_all_kept() {
        assert_eq!(
            without_requests(arguments(&["--verbose"])),
            arguments(&["--verbose"])
        );
    }

    #[test]
    fn an_open_without_a_folder_is_dropped_too() {
        let kept = without_requests(arguments(&["--verbose", "--open"]));

        assert_eq!(kept, arguments(&["--verbose"]));
    }

    fn text(path: &Path) -> &str {
        path.to_str().expect("text")
    }

    #[test]
    fn asks_for_the_folder_after_open() {
        let root = tempfile::tempdir().expect("a temporary folder");
        let folder = root.path().canonicalize().expect("a path");

        let found = folder_to_open(
            &arguments(&["arden-code.exe", "--open", text(root.path())]),
            None,
        );

        assert_eq!(found, Ok(Some(plain(&folder))));
    }

    #[test]
    fn reads_a_relative_folder_from_the_folder_the_second_copy_was_started_in() {
        let root = tempfile::tempdir().expect("a temporary folder");
        std::fs::create_dir(root.path().join("project")).expect("a folder");

        let found = folder_to_open(&arguments(&["--open", "project"]), Some(root.path()));

        assert_eq!(
            found,
            Ok(Some(plain(
                &root.path().join("project").canonicalize().expect("a path")
            )))
        );
        assert_eq!(
            folder_to_open(&arguments(&["--open", "project"]), None),
            Err(NotOpened::NoWorkingFolder(PathBuf::from("project")))
        );
    }

    #[test]
    fn asks_for_nothing_without_open() {
        assert_eq!(
            folder_to_open(&arguments(&["arden-code.exe"]), None),
            Ok(None)
        );
    }

    #[test]
    fn says_why_a_folder_asked_for_is_not_opened() {
        let root = tempfile::tempdir().expect("a temporary folder");
        std::fs::write(root.path().join("file.txt"), "x").expect("a file");

        assert_eq!(
            folder_to_open(&arguments(&["--open"]), None),
            Err(NotOpened::NoFolderGiven)
        );
        assert_eq!(
            folder_to_open(&arguments(&["--open", "nowhere"]), Some(root.path())),
            Err(NotOpened::Missing(root.path().join("nowhere")))
        );
        assert_eq!(
            folder_to_open(&arguments(&["--open", "file.txt"]), Some(root.path())),
            Err(NotOpened::NotAFolder(root.path().join("file.txt"))),
            "a file is not a folder"
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_whose_name_is_not_text_is_not_opened() {
        use std::os::unix::ffi::OsStringExt;

        let root = tempfile::tempdir().expect("a temporary folder");
        let name = OsString::from_vec(b"folder-\xff".to_vec());
        if std::fs::create_dir(root.path().join(&name)).is_err() {
            // The file system takes only text names.
            return;
        }

        let found = folder_to_open(&[OsString::from("--open"), name.clone()], Some(root.path()));

        assert!(matches!(found, Err(NotOpened::NotUnicode(_))), "{found:?}");
        assert_eq!(
            not_unicode([OsString::from("--open"), name.clone()]),
            Some(name)
        );
        assert_eq!(not_unicode(arguments(&["--open", "text"])), None);
    }

    #[test]
    fn the_path_has_no_verbatim_prefix() {
        let root = tempfile::tempdir().expect("a temporary folder");

        let found = folder_to_open(&arguments(&["--open", text(root.path())]), None)
            .expect("a request")
            .expect("a folder");

        assert!(!found.to_string_lossy().starts_with(r"\\?\"));
    }
}
