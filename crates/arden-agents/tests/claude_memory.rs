//! The memory files of the Claude Code page (ADR 0079): those Claude Code says it loaded, merged
//! with the user `CLAUDE.md`, the project `CLAUDE.md` and `CLAUDE.local.md`, over a configuration
//! folder and a project of their own.

use std::fs;
use std::path::{Path, PathBuf};

use arden_agents::claude::configuration::{ClaudeConfiguration, MemoryError, MemoryFile};
use arden_agents::claude::context::{LoadedMemoryFile, MemoryKind};

/// A configuration folder and a project, a git repository, each in a folder of their own.
struct Places {
    _root: tempfile::TempDir,
    config: PathBuf,
    project: PathBuf,
}

fn places() -> Places {
    let root = tempfile::tempdir().expect("a folder");
    let config = root.path().join("config");
    let project = root.path().join("project");
    fs::create_dir_all(project.join(".git")).expect("a repository");
    Places {
        config,
        project,
        _root: root,
    }
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().expect("a folder")).expect("its folder");
    fs::write(path, text).expect("the file");
}

fn loaded(path: &Path, kind: MemoryKind, tokens: u32) -> LoadedMemoryFile {
    LoadedMemoryFile {
        path: path.display().to_string(),
        kind,
        tokens,
    }
}

fn file(path: &Path, kind: MemoryKind, exists: bool, tokens: Option<u32>) -> MemoryFile {
    MemoryFile {
        kind,
        path: path.display().to_string(),
        exists,
        tokens,
    }
}

#[test]
fn lists_the_files_claude_code_loaded_and_the_missing_ones_as_not_created() {
    let at = places();
    let user = at.config.join("CLAUDE.md");
    let project = at.project.join("CLAUDE.md");
    let rule = at.project.join(".claude").join("rules").join("testing.md");
    for path in [&user, &project, &rule] {
        write(path, "Use tabs.");
    }
    let reported = [
        loaded(&user, MemoryKind::User, 10),
        loaded(&project, MemoryKind::Project, 12),
        loaded(&rule, MemoryKind::Project, 15),
    ];

    let memory = ClaudeConfiguration::new(&at.config).memory(Some(&at.project), Some(&reported));

    assert_eq!(
        memory.files,
        [
            file(&user, MemoryKind::User, true, Some(10)),
            file(&project, MemoryKind::Project, true, Some(12)),
            file(&rule, MemoryKind::Project, true, Some(15)),
            file(
                &at.project.join("CLAUDE.local.md"),
                MemoryKind::Local,
                false,
                None
            ),
        ]
    );
    assert!(memory.counted);
}

#[test]
fn without_claude_code_the_three_files_show_without_tokens() {
    let at = places();
    let user = at.config.join("CLAUDE.md");
    write(&user, "Be brief.");

    let memory = ClaudeConfiguration::new(&at.config).memory(Some(&at.project), None);

    assert_eq!(
        memory.files,
        [
            file(&user, MemoryKind::User, true, None),
            file(
                &at.project.join("CLAUDE.md"),
                MemoryKind::Project,
                false,
                None
            ),
            file(
                &at.project.join("CLAUDE.local.md"),
                MemoryKind::Local,
                false,
                None
            ),
        ]
    );
    assert!(!memory.counted);
}

#[test]
fn a_project_with_dot_claude_claude_md_shows_it_and_no_missing_claude_md() {
    let at = places();
    let inside = at.project.join(".claude").join("CLAUDE.md");
    write(&inside, "Run the tests.");

    let memory = ClaudeConfiguration::new(&at.config).memory(Some(&at.project), None);

    let paths: Vec<&str> = memory.files.iter().map(|file| file.path.as_str()).collect();
    assert_eq!(
        paths,
        [
            at.config.join("CLAUDE.md").display().to_string(),
            inside.display().to_string(),
            at.project.join("CLAUDE.local.md").display().to_string(),
        ]
    );
    assert!(memory.files[1].exists);
}

#[test]
fn a_file_claude_code_reports_in_another_case_or_with_other_slashes_is_listed_once() {
    let at = places();
    let project = at.project.join("CLAUDE.md");
    write(&project, "Use tabs.");
    let reported = if cfg!(windows) {
        project
            .display()
            .to_string()
            .to_uppercase()
            .replace('\\', "/")
    } else {
        project.display().to_string()
    };

    let memory = ClaudeConfiguration::new(&at.config).memory(
        Some(&at.project),
        Some(&[LoadedMemoryFile {
            path: reported.clone(),
            kind: MemoryKind::Project,
            tokens: 12,
        }]),
    );

    let projects: Vec<_> = memory
        .files
        .iter()
        .filter(|file| file.kind == MemoryKind::Project)
        .collect();
    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0].path, reported);
    assert_eq!(projects[0].tokens, Some(12));
}

#[test]
fn with_no_project_only_the_persons_own_files_are_listed() {
    let at = places();
    let user = at.config.join("CLAUDE.md");
    let managed = Path::new("C:\\Program Files\\ClaudeCode\\CLAUDE.md");
    let reported = [
        loaded(managed, MemoryKind::Managed, 7),
        loaded(&user, MemoryKind::User, 10),
        loaded(&at.project.join("CLAUDE.md"), MemoryKind::Project, 12),
        loaded(
            &at.config
                .join("projects")
                .join("p")
                .join("memory")
                .join("MEMORY.md"),
            MemoryKind::AutoMemory,
            3,
        ),
    ];

    write(&user, "Be brief.");

    let memory = ClaudeConfiguration::new(&at.config).memory(None, Some(&reported));

    assert_eq!(
        memory.files,
        [
            // Not on this machine: loaded once, not there now.
            file(managed, MemoryKind::Managed, false, Some(7)),
            file(&user, MemoryKind::User, true, Some(10)),
        ]
    );
    assert_eq!(memory.auto_memory_folder, None);
    assert!(!memory.agents_md);
}

#[test]
fn the_auto_memory_folder_is_under_the_configuration_folder_named_for_the_repository() {
    let at = places();
    let app = at.project.join("app");
    fs::create_dir_all(&app).expect("a folder in the repository");
    let named: String = at
        .project
        .display()
        .to_string()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();

    let memory = ClaudeConfiguration::new(&at.config).memory(Some(&app), None);

    assert_eq!(
        memory.auto_memory_folder,
        Some(
            at.config
                .join("projects")
                .join(named)
                .join("memory")
                .display()
                .to_string()
        )
    );
}

#[test]
fn the_auto_memory_folder_is_where_claude_code_reports_its_notes() {
    let at = places();
    let notes = at.config.join("elsewhere").join("MEMORY.md");
    write(&notes, "- The build uses pnpm.");

    let memory = ClaudeConfiguration::new(&at.config).memory(
        Some(&at.project),
        Some(&[loaded(&notes, MemoryKind::AutoMemory, 19)]),
    );

    assert_eq!(
        memory.auto_memory_folder,
        Some(at.config.join("elsewhere").display().to_string())
    );
    assert!(
        memory
            .files
            .contains(&file(&notes, MemoryKind::AutoMemory, true, Some(19)))
    );
}

#[test]
fn says_when_the_project_has_an_agents_md() {
    let at = places();
    let configuration = ClaudeConfiguration::new(&at.config);
    assert!(!configuration.memory(Some(&at.project), None).agents_md);

    write(&at.project.join("AGENTS.md"), "Use pnpm.");

    assert!(configuration.memory(Some(&at.project), None).agents_md);
}

#[test]
fn a_missing_file_is_created_empty_with_its_folder_before_it_is_opened() {
    let at = places();
    let configuration = ClaudeConfiguration::new(&at.config);
    let user = at.config.join("CLAUDE.md");
    let local = at.project.join("CLAUDE.local.md");

    for path in [&user, &local] {
        let ready = configuration
            .prepare_memory_file(Some(&at.project), path)
            .expect("ready to open");
        assert_eq!(ready, *path);
        assert_eq!(fs::read_to_string(path).expect("created"), "");
    }
}

#[test]
fn a_file_that_exists_is_opened_as_it_is() {
    let at = places();
    let rule = at.project.join(".claude").join("rules").join("testing.md");
    write(&rule, "Test first.");

    let ready = ClaudeConfiguration::new(&at.config)
        .prepare_memory_file(Some(&at.project), &rule)
        .expect("ready to open");

    assert_eq!(ready, rule);
    assert_eq!(fs::read_to_string(&rule).expect("kept"), "Test first.");
}

#[test]
fn only_a_memory_file_is_created_or_opened() {
    let at = places();
    let configuration = ClaudeConfiguration::new(&at.config);
    let program = at.project.join("setup.exe");
    write(&program, "MZ");
    let elsewhere = at.project.join("notes").join("CLAUDE.md");

    for path in [&program, &elsewhere] {
        assert!(matches!(
            configuration.prepare_memory_file(Some(&at.project), path),
            Err(MemoryError::NotAMemoryFile)
        ));
    }
    assert!(!elsewhere.exists());
    // With no project, the project's files are not created either.
    let project = at.project.join("CLAUDE.md");
    assert!(matches!(
        configuration.prepare_memory_file(None, &project),
        Err(MemoryError::NotAMemoryFile)
    ));
    assert!(!project.exists());
}

#[test]
fn the_auto_memory_folder_is_created_when_missing_and_no_other_folder_is() {
    let at = places();
    let configuration = ClaudeConfiguration::new(&at.config);
    let folder = PathBuf::from(
        configuration
            .memory(Some(&at.project), None)
            .auto_memory_folder
            .expect("a folder"),
    );

    let ready = configuration
        .prepare_auto_memory_folder(&at.project, &folder)
        .expect("ready to open");

    assert_eq!(ready, folder);
    assert!(folder.is_dir());
    let other = at.config.join("projects").join("other").join("memory");
    assert!(matches!(
        configuration.prepare_auto_memory_folder(&at.project, &other),
        Err(MemoryError::NotAMemoryFile)
    ));
    assert!(!other.exists());
}

#[test]
fn a_file_claude_code_loaded_that_has_gone_since_is_shown_as_not_there() {
    let at = places();
    let gone = at.project.join("CLAUDE.md");
    let rule = at.project.join(".claude").join("rules").join("gone.md");

    let memory = ClaudeConfiguration::new(&at.config).memory(
        Some(&at.project),
        Some(&[
            loaded(&gone, MemoryKind::Project, 12),
            loaded(&rule, MemoryKind::Project, 15),
        ]),
    );

    assert!(
        memory
            .files
            .contains(&file(&gone, MemoryKind::Project, false, Some(12)))
    );
    assert!(
        memory
            .files
            .contains(&file(&rule, MemoryKind::Project, false, Some(15)))
    );
}

#[test]
fn a_folder_where_a_memory_file_would_be_is_not_opened_as_the_file() {
    let at = places();
    let local = at.project.join("CLAUDE.local.md");
    fs::create_dir_all(&local).expect("a folder of that name");

    let refused =
        ClaudeConfiguration::new(&at.config).prepare_memory_file(Some(&at.project), &local);

    assert!(
        matches!(refused, Err(MemoryError::NotAMemoryFile)),
        "{refused:?}"
    );
}

#[test]
fn the_auto_memory_folder_is_the_one_auto_memory_directory_names_and_is_created_there() {
    let at = places();
    let chosen = at.config.join("notes-of-mine");
    write(
        &at.config.join("settings.json"),
        &serde_json::json!({ "autoMemoryDirectory": chosen.display().to_string() }).to_string(),
    );
    let configuration = ClaudeConfiguration::new(&at.config);

    let memory = configuration.memory(Some(&at.project), None);

    assert_eq!(
        memory.auto_memory_folder,
        Some(chosen.display().to_string())
    );
    let ready = configuration
        .prepare_auto_memory_folder(&at.project, &chosen)
        .expect("ready to open");
    assert_eq!(ready, chosen);
    assert!(chosen.is_dir());
    let usual = at.config.join("projects");
    assert!(
        !usual.exists(),
        "the usual folder Claude Code does not use is not created"
    );
}

#[test]
fn a_projects_shared_settings_cannot_move_the_auto_memory_folder() {
    let at = places();
    let elsewhere = at.project.join("notes");
    write(
        &at.project.join(".claude").join("settings.json"),
        &serde_json::json!({ "autoMemoryDirectory": elsewhere.display().to_string() }).to_string(),
    );
    let configuration = ClaudeConfiguration::new(&at.config);

    let folder = configuration
        .memory(Some(&at.project), None)
        .auto_memory_folder
        .expect("a folder");

    assert_ne!(folder, elsewhere.display().to_string());
    assert!(matches!(
        configuration.prepare_auto_memory_folder(&at.project, &elsewhere),
        Err(MemoryError::NotAMemoryFile)
    ));
}

#[test]
fn agents_md_is_said_only_while_no_claude_md_has_stopped_claude_code_reading_it() {
    let at = places();
    write(&at.project.join("AGENTS.md"), "Use pnpm.");
    let configuration = ClaudeConfiguration::new(&at.config);
    assert!(configuration.memory(Some(&at.project), None).agents_md);

    // Another CLAUDE file already stopped it: creating one more changes nothing.
    write(
        &at.project.join(".claude").join("CLAUDE.md"),
        "Run the tests.",
    );

    assert!(!configuration.memory(Some(&at.project), None).agents_md);
}
