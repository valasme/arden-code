//! The folder a person types after `/add-dir` or `/cd`, made a full path (ADR 0074).

use std::path::{Component, Path, PathBuf};

/// Why a typed folder cannot be used.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FolderProblem {
    /// Nothing is there, or it is a file.
    NotFound,
    /// A network folder, such as `\\server\share`, which Claude Code does not take.
    Network,
}

/// The full path of a typed folder: as it is when full, else from the project folder, with `~`
/// for the home folder. `.` and `..` are followed, and it must be a folder that is there.
///
/// # Errors
///
/// [`FolderProblem::Network`] for a network folder, which is not looked up, as looking one up can
/// reach the computer it names; [`FolderProblem::NotFound`] when nothing is there, or a file is.
pub fn resolve(typed: &str, project: &Path, home: Option<&Path>) -> Result<PathBuf, FolderProblem> {
    let typed = typed.trim();
    if is_network(typed) {
        return Err(FolderProblem::Network);
    }
    let joined = match typed.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with(['/', '\\']) => home
            .ok_or(FolderProblem::NotFound)?
            .join(rest.trim_start_matches(['/', '\\'])),
        _ => project.join(typed),
    };
    let folder = plain(&joined);
    if folder.is_dir() {
        Ok(folder)
    } else {
        Err(FolderProblem::NotFound)
    }
}

/// The nearest folder that is there and holds a path, or is it, from the project folder when the
/// path is relative (ADR 0078): a file's folder, or the one above a folder not made yet. Nothing
/// for a network path, which is not looked up, or when no folder above it is there.
#[must_use]
pub fn holding(path: &str, project: &Path) -> Option<PathBuf> {
    if is_network(path) {
        return None;
    }
    let mut folder = plain(&project.join(path.trim()));
    while !folder.is_dir() {
        if !folder.pop() {
            return None;
        }
    }
    Some(folder)
}

/// Whether a path names a folder on another computer: `\\server\share`, `//server/share` or
/// `\\?\UNC\server\share`, but not a local path written `\\?\C:\…` or `\\.\…`.
fn is_network(typed: &str) -> bool {
    let slashes = typed.replace('/', "\\");
    if let Some(verbatim) = slashes.strip_prefix(r"\\?\") {
        return verbatim.to_ascii_uppercase().starts_with(r"UNC\");
    }
    slashes.starts_with(r"\\") && !slashes.starts_with(r"\\.\")
}

/// The path with `.` dropped and each `..` taking the folder before it away, without asking the
/// disk, and with no last slash.
fn plain(path: &Path) -> PathBuf {
    let mut plain = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                plain.pop();
            }
            other => plain.push(other),
        }
    }
    plain
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder that exists, inside a temporary one, and that temporary folder.
    fn folders() -> (tempfile::TempDir, PathBuf) {
        let root = tempfile::tempdir().expect("a temporary folder");
        let project = root.path().join("app");
        std::fs::create_dir_all(project.join("docs")).expect("made");
        std::fs::create_dir_all(root.path().join("shared")).expect("made");
        std::fs::write(project.join("notes.txt"), "notes").expect("written");
        (root, project)
    }

    #[test]
    fn a_full_path_is_taken_as_it_is() {
        let (root, project) = folders();
        let shared = root.path().join("shared");

        assert_eq!(
            resolve(&shared.display().to_string(), &project, None),
            Ok(shared)
        );
    }

    #[test]
    fn a_relative_path_is_from_the_project_folder_and_dots_are_followed() {
        let (root, project) = folders();

        assert_eq!(resolve("docs", &project, None), Ok(project.join("docs")));
        assert_eq!(
            resolve("../shared", &project, None),
            Ok(root.path().join("shared"))
        );
        assert_eq!(
            resolve(" ./docs/ ", &project, None),
            Ok(project.join("docs")),
            "spaces around it and a last slash are dropped"
        );
    }

    #[test]
    fn a_tilde_is_the_home_folder() {
        let (root, project) = folders();

        assert_eq!(
            resolve("~/shared", &project, Some(root.path())),
            Ok(root.path().join("shared"))
        );
        assert_eq!(
            resolve("~", &project, Some(root.path())),
            Ok(root.path().to_path_buf())
        );
    }

    #[test]
    fn a_path_with_nothing_there_or_a_file_is_not_found() {
        let (_root, project) = folders();

        assert_eq!(
            resolve("missing", &project, None),
            Err(FolderProblem::NotFound)
        );
        assert_eq!(
            resolve("notes.txt", &project, None),
            Err(FolderProblem::NotFound)
        );
        assert_eq!(
            resolve("~/shared", &project, None),
            Err(FolderProblem::NotFound),
            "no home folder known"
        );
    }

    #[test]
    fn a_network_folder_is_refused_without_looking_it_up() {
        let (_root, project) = folders();

        for typed in [r"\\server\share", "//server/share", r"\\?\UNC\server\share"] {
            assert_eq!(
                resolve(typed, &project, None),
                Err(FolderProblem::Network),
                "{typed}"
            );
        }
    }
}
