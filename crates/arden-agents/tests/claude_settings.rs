//! Where Claude Code's settings files are for a project, scope by scope (ADR 0079), over a home
//! folder, a configuration folder, a managed folder and projects of their own.

use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};

use arden_agents::claude::configuration::{ClaudeConfiguration, SettingsFile, SettingsScope};

/// A home folder with Claude Code's configuration in `.claude`, a managed folder, and a project, a
/// git repository, each in a folder of their own.
struct Places {
    _root: tempfile::TempDir,
    home: PathBuf,
    managed: PathBuf,
    project: PathBuf,
}

fn places() -> Places {
    let root = tempfile::tempdir().expect("a folder");
    let home = root.path().join("home");
    let managed = root.path().join("managed");
    let project = root.path().join("work").join("billing-api");
    fs::create_dir_all(home.join(".claude")).expect("a home folder");
    fs::create_dir_all(&managed).expect("a managed folder");
    fs::create_dir_all(project.join(".git")).expect("a repository");
    Places {
        home,
        managed,
        project,
        _root: root,
    }
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().expect("a folder")).expect("its folder");
    fs::write(path, text).expect("the file");
}

fn configuration(at: &Places) -> ClaudeConfiguration {
    ClaudeConfiguration::for_person(None, Some(&at.home))
        .expect("a configuration")
        .with_managed_folder(&at.managed)
}

fn file(scope: SettingsScope, path: &Path) -> SettingsFile {
    SettingsFile {
        scope,
        path: path.to_path_buf(),
    }
}

/// The files of one scope.
fn of(files: &[SettingsFile], scope: SettingsScope) -> Vec<PathBuf> {
    files
        .iter()
        .filter(|file| file.scope == scope)
        .map(|file| file.path.clone())
        .collect()
}

#[test]
fn the_user_file_is_in_the_configuration_folder_under_the_home_folder_or_claude_config_dir() {
    let at = places();
    let elsewhere = at.home.join("elsewhere");

    let home = ClaudeConfiguration::for_person(None, Some(&at.home)).expect("a configuration");
    let moved = ClaudeConfiguration::for_person(Some(elsewhere.as_os_str()), Some(&at.home))
        .expect("a configuration");
    let unset = ClaudeConfiguration::for_person(Some(OsStr::new("")), Some(&at.home))
        .expect("a configuration");

    assert_eq!(
        of(&home.settings_files(None), SettingsScope::User),
        [at.home.join(".claude").join("settings.json")]
    );
    assert_eq!(
        of(&moved.settings_files(None), SettingsScope::User),
        [elsewhere.join("settings.json")]
    );
    assert_eq!(
        of(&unset.settings_files(None), SettingsScope::User),
        [at.home.join(".claude").join("settings.json")]
    );
    assert!(ClaudeConfiguration::for_person(None, None).is_none());
}

#[test]
fn the_project_and_local_files_are_in_the_projects_claude_folder() {
    let at = places();
    let files = configuration(&at).settings_files(Some(&at.project));

    assert_eq!(
        files[..3],
        [
            file(
                SettingsScope::User,
                &at.home.join(".claude").join("settings.json")
            ),
            file(
                SettingsScope::Project,
                &at.project.join(".claude").join("settings.json")
            ),
            file(
                SettingsScope::Local,
                &at.project.join(".claude").join("settings.local.json")
            ),
        ]
    );
}

#[test]
fn with_no_project_there_are_no_project_or_local_files() {
    let at = places();
    let files = configuration(&at).settings_files(None);

    assert!(of(&files, SettingsScope::Project).is_empty());
    assert!(of(&files, SettingsScope::Local).is_empty());
}

/// A folder of a git repository: `api` in the repository `monorepo`.
fn folder_in_a_repository(at: &Places) -> (PathBuf, PathBuf) {
    let root = at.project.parent().expect("a folder").join("monorepo");
    let folder = root.join("api");
    fs::create_dir_all(root.join(".git")).expect("a repository");
    fs::create_dir_all(&folder).expect("a folder in it");
    (root, folder)
}

#[test]
#[cfg(windows)]
fn on_windows_the_local_file_stays_with_the_project_file_in_a_folder_of_a_repository() {
    let at = places();
    let (_, folder) = folder_in_a_repository(&at);

    let files = configuration(&at).settings_files(Some(&folder));

    assert_eq!(
        of(&files, SettingsScope::Local),
        [folder.join(".claude").join("settings.local.json")]
    );
}

#[test]
#[cfg(not(windows))]
fn the_local_file_is_at_the_repository_root_for_a_folder_in_it() {
    let at = places();
    let (root, folder) = folder_in_a_repository(&at);

    let files = configuration(&at).settings_files(Some(&folder));

    assert_eq!(
        of(&files, SettingsScope::Local),
        [root.join(".claude").join("settings.local.json")]
    );
}

#[test]
fn outside_git_the_local_file_stays_with_the_project_file() {
    let at = places();
    let folder = at.home.parent().expect("a folder").join("scratch");
    fs::create_dir_all(&folder).expect("a folder outside git");

    let files = configuration(&at).settings_files(Some(&folder));

    assert_eq!(
        of(&files, SettingsScope::Local),
        [folder.join(".claude").join("settings.local.json")]
    );
}

#[test]
fn when_the_repository_root_is_the_home_folder_the_local_file_stays_with_the_project_file() {
    let at = places();
    fs::create_dir_all(at.home.join(".git")).expect("a repository of the home folder");
    let folder = at.home.join("notes");
    fs::create_dir_all(&folder).expect("a folder in it");

    let files = configuration(&at).settings_files(Some(&folder));

    assert_eq!(
        of(&files, SettingsScope::Local),
        [folder.join(".claude").join("settings.local.json")]
    );
}

#[test]
#[cfg(not(windows))]
fn in_a_worktree_the_local_file_is_at_the_main_checkouts_root() {
    let at = places();
    let main = at.project.clone();
    let git = main.join(".git");
    let linked = git.join("worktrees").join("feature");
    write(&linked.join("commondir"), "../..\n");
    let worktree = at.project.parent().expect("a folder").join("feature");
    write(
        &worktree.join(".git"),
        &format!("gitdir: {}\n", linked.display()),
    );
    let folder = worktree.join("api");
    fs::create_dir_all(&folder).expect("a folder in the worktree");

    let files = configuration(&at).settings_files(Some(&folder));

    assert_eq!(
        of(&files, SettingsScope::Local),
        [main.join(".claude").join("settings.local.json")]
    );
}

#[test]
fn the_managed_files_are_the_managed_file_and_each_drop_in_by_name() {
    let at = places();
    let drop_ins = at.managed.join("managed-settings.d");
    write(&at.managed.join("managed-settings.json"), "{}");
    write(&drop_ins.join("20-hooks.json"), "{}");
    write(&drop_ins.join("10-security.json"), "{}");
    write(&drop_ins.join("notes.txt"), "Not settings.");
    write(&drop_ins.join(".hidden.json"), "{}");

    let files = configuration(&at).settings_files(Some(&at.project));

    assert_eq!(
        of(&files, SettingsScope::Managed),
        [
            at.managed.join("managed-settings.json"),
            drop_ins.join("10-security.json"),
            drop_ins.join("20-hooks.json"),
        ]
    );
    assert_eq!(
        files.last().map(|file| file.scope),
        Some(SettingsScope::Managed)
    );
}

#[test]
fn with_no_managed_folder_there_are_no_managed_files() {
    let at = places();

    let none = ClaudeConfiguration::for_person(None, Some(&at.home)).expect("a configuration");
    let empty = configuration(&at);

    assert!(of(&none.settings_files(None), SettingsScope::Managed).is_empty());
    assert!(of(&empty.settings_files(None), SettingsScope::Managed).is_empty());
}

#[test]
#[cfg(not(windows))]
fn a_local_file_an_earlier_claude_code_left_in_the_folder_is_read_after_the_roots() {
    let at = places();
    let (root, folder) = folder_in_a_repository(&at);
    let earlier = folder.join(".claude").join("settings.local.json");
    write(&earlier, "{}");

    let files = configuration(&at).settings_files(Some(&folder));

    assert_eq!(
        of(&files, SettingsScope::Local),
        [root.join(".claude").join("settings.local.json"), earlier]
    );
}

#[test]
fn a_path_is_known_as_a_settings_file_only_when_it_is_one_of_the_projects() {
    let at = places();
    let project_file = at.project.join(".claude").join("settings.json");
    let configuration = configuration(&at);

    assert_eq!(
        configuration.settings_file_at(Some(&at.project), &project_file),
        Some(file(SettingsScope::Project, &project_file))
    );
    assert_eq!(configuration.settings_file_at(None, &project_file), None);
    assert_eq!(
        configuration.settings_file_at(Some(&at.project), &at.project.join("secrets.json")),
        None
    );
}

#[test]
#[cfg(windows)]
fn on_windows_a_path_is_known_whatever_the_case_of_its_letters_and_its_slashes() {
    let at = places();
    let project_file = at.project.join(".claude").join("settings.json");
    let typed = project_file
        .display()
        .to_string()
        .to_uppercase()
        .replace('\\', "/");

    let found = configuration(&at).settings_file_at(Some(&at.project), Path::new(&typed));

    assert_eq!(found, Some(file(SettingsScope::Project, &project_file)));
}
