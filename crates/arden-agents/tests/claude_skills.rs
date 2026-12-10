//! The skills of the Claude Code page (ADR 0079): those Claude Code lists, with their source and
//! tokens, and the state the settings files' `skillOverrides` give each, which On, Name only and
//! Off write to the local file, over a home folder, a managed folder and a project of their own.

use std::fs;
use std::path::{Path, PathBuf};

use arden_agents::claude::configuration::{
    BrokenSettingsFile, ClaudeConfiguration, SettingsScope, SettingsWriteError, Skill,
    SkillListing, SkillState,
};
use arden_agents::claude::context::{LoadedSkill, LoadedSkills, SkillSource};

/// A home folder with Claude Code's configuration in `.claude`, a managed folder, and a project
/// outside git, each in a folder of their own.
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
    fs::create_dir_all(&project).expect("a project");
    Places {
        home,
        managed,
        project,
        _root: root,
    }
}

fn configuration(at: &Places) -> ClaudeConfiguration {
    ClaudeConfiguration::for_person(None, Some(&at.home))
        .expect("a configuration")
        .with_managed_folder(&at.managed)
}

fn loaded(name: &str, source: SkillSource, plugin: Option<&str>, tokens: u32) -> LoadedSkill {
    LoadedSkill {
        name: name.to_owned(),
        source,
        plugin: plugin.map(str::to_owned),
        path: None,
        tokens,
    }
}

fn skill(
    name: &str,
    source: SkillSource,
    plugin: Option<&str>,
    tokens: Option<u32>,
    state: SkillState,
    set_in: Option<SettingsScope>,
) -> Skill {
    Skill {
        name: name.to_owned(),
        source,
        plugin: plugin.map(str::to_owned),
        tokens,
        state,
        set_in,
    }
}

#[test]
fn lists_each_skill_claude_code_lists_with_its_source_and_tokens_and_what_the_listing_costs() {
    let at = places();
    let listed = LoadedSkills {
        total: 5,
        included: 3,
        tokens: 1_020,
        skills: vec![
            loaded("tidy-notes", SkillSource::Personal, None, 19),
            loaded("release-check", SkillSource::Project, None, 23),
            loaded("greet:hello", SkillSource::Plugin, Some("greet"), 16),
            loaded("dataviz", SkillSource::BuiltIn, None, 482),
            loaded("code-review", SkillSource::BuiltIn, None, 480),
        ],
    };

    let skills = configuration(&at).skills(Some(&at.project), Some(&listed));

    assert_eq!(
        skills.listing,
        Some(SkillListing {
            total: 5,
            included: 3,
            tokens: 1_020,
        })
    );
    // By source, as Claude Code's own /skills groups them, and by name within one.
    assert_eq!(
        skills.skills,
        [
            skill(
                "tidy-notes",
                SkillSource::Personal,
                None,
                Some(19),
                SkillState::On,
                None
            ),
            skill(
                "release-check",
                SkillSource::Project,
                None,
                Some(23),
                SkillState::On,
                None
            ),
            skill(
                "greet:hello",
                SkillSource::Plugin,
                Some("greet"),
                Some(16),
                SkillState::On,
                None
            ),
            skill(
                "code-review",
                SkillSource::BuiltIn,
                None,
                Some(480),
                SkillState::On,
                None
            ),
            skill(
                "dataviz",
                SkillSource::BuiltIn,
                None,
                Some(482),
                SkillState::On,
                None
            ),
        ]
    );
    assert_eq!(skills.broken, []);
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().expect("a folder")).expect("its folder");
    fs::write(path, text).expect("the file");
}

impl Places {
    fn user_file(&self) -> PathBuf {
        self.home.join(".claude").join("settings.json")
    }

    fn project_file(&self) -> PathBuf {
        self.project.join(".claude").join("settings.json")
    }

    fn local_file(&self) -> PathBuf {
        self.project.join(".claude").join("settings.local.json")
    }

    fn managed_file(&self) -> PathBuf {
        self.managed.join("managed-settings.json")
    }
}

/// What Claude Code lists when every one of `skills` fits its listing, at 10 tokens each.
fn listing_of(skills: Vec<LoadedSkill>) -> LoadedSkills {
    let total = u32::try_from(skills.len()).expect("a few");
    LoadedSkills {
        total,
        included: total,
        tokens: 10 * total,
        skills,
    }
}

#[test]
fn each_skills_state_is_the_one_claude_code_applies_from_the_settings_files_skill_overrides() {
    let at = places();
    write(
        &at.user_file(),
        r#"{ "skillOverrides": { "tidy-notes": "off", "code-review": "name-only", "dataviz": "name-only" } }"#,
    );
    write(
        &at.project_file(),
        r#"{ "skillOverrides": { "release-check": "user-invocable-only" } }"#,
    );
    write(
        &at.local_file(),
        r#"{ "skillOverrides": { "tidy-notes": "name-only", "greet:hello": "off", "dataviz": "sometimes" } }"#,
    );
    write(
        &at.managed_file(),
        r#"{ "skillOverrides": { "code-review": "on" } }"#,
    );
    let listed = listing_of(vec![
        loaded("tidy-notes", SkillSource::Personal, None, 3),
        loaded("release-check", SkillSource::Project, None, 10),
        loaded("greet:hello", SkillSource::Plugin, Some("greet"), 10),
        loaded("code-review", SkillSource::BuiltIn, None, 10),
        loaded("dataviz", SkillSource::BuiltIn, None, 3),
    ]);

    let skills = configuration(&at).skills(Some(&at.project), Some(&listed));

    let states: Vec<_> = skills
        .skills
        .iter()
        .map(|skill| (skill.name.as_str(), skill.state, skill.set_in))
        .collect();
    assert_eq!(
        states,
        [
            // The local file's over the user's.
            (
                "tidy-notes",
                SkillState::NameOnly,
                Some(SettingsScope::Local)
            ),
            (
                "release-check",
                SkillState::UserInvocableOnly,
                Some(SettingsScope::Project)
            ),
            // A plugin's skill goes with its plugin, whatever the files say.
            ("greet:hello", SkillState::On, None),
            // The organization's over every other.
            ("code-review", SkillState::On, Some(SettingsScope::Managed)),
            // A value Claude Code does not know is none.
            ("dataviz", SkillState::NameOnly, Some(SettingsScope::User)),
        ]
    );
}

#[test]
fn a_skill_turned_off_or_user_only_that_claude_code_does_not_list_is_listed_with_no_tokens() {
    let at = places();
    write(
        &at.home
            .join(".claude")
            .join("skills")
            .join("tidy-notes")
            .join("SKILL.md"),
        "---\nname: tidy-notes\n---\n",
    );
    write(
        &at.project
            .join(".claude")
            .join("skills")
            .join("release-check")
            .join("SKILL.md"),
        "---\nname: release-check\n---\n",
    );
    write(
        &at.user_file(),
        r#"{ "skillOverrides": { "tidy-notes": "off", "gone": "name-only", "greet:hello": "off" } }"#,
    );
    write(
        &at.project_file(),
        r#"{ "skillOverrides": { "release-check": "user-invocable-only" } }"#,
    );
    write(
        &at.local_file(),
        r#"{ "skillOverrides": { "dataviz": "off" } }"#,
    );
    let listed = listing_of(vec![loaded("code-review", SkillSource::BuiltIn, None, 10)]);

    let skills = configuration(&at).skills(Some(&at.project), Some(&listed));

    assert_eq!(
        skills.skills,
        [
            skill(
                "tidy-notes",
                SkillSource::Personal,
                None,
                None,
                SkillState::Off,
                Some(SettingsScope::User)
            ),
            skill(
                "release-check",
                SkillSource::Project,
                None,
                None,
                SkillState::UserInvocableOnly,
                Some(SettingsScope::Project)
            ),
            skill(
                "code-review",
                SkillSource::BuiltIn,
                None,
                Some(10),
                SkillState::On,
                None
            ),
            // With no SKILL.md of the person's or the project's, it is one of Claude Code's own.
            skill(
                "dataviz",
                SkillSource::BuiltIn,
                None,
                None,
                SkillState::Off,
                Some(SettingsScope::Local)
            ),
        ]
    );
}

#[test]
fn a_broken_settings_file_is_listed_as_broken_and_the_others_still_give_their_states() {
    let at = places();
    write(&at.local_file(), "{ \"skillOverrides\": ");
    write(
        &at.user_file(),
        r#"{ "skillOverrides": { "tidy-notes": "name-only" } }"#,
    );
    let listed = listing_of(vec![loaded("tidy-notes", SkillSource::Personal, None, 3)]);

    let skills = configuration(&at).skills(Some(&at.project), Some(&listed));

    assert_eq!(
        skills.skills,
        [skill(
            "tidy-notes",
            SkillSource::Personal,
            None,
            Some(3),
            SkillState::NameOnly,
            Some(SettingsScope::User)
        )]
    );
    assert_eq!(
        skills.broken,
        [BrokenSettingsFile {
            scope: SettingsScope::Local,
            path: at.local_file().display().to_string(),
            why: "EOF while parsing a value at line 1 column 20".to_owned(),
        }]
    );
}

#[test]
fn without_claude_codes_listing_no_skill_is_listed() {
    let at = places();
    write(
        &at.user_file(),
        r#"{ "skillOverrides": { "dataviz": "off" } }"#,
    );

    let skills = configuration(&at).skills(Some(&at.project), None);

    assert_eq!(skills.skills, []);
    assert_eq!(skills.listing, None);
}

fn read(path: &Path) -> String {
    fs::read_to_string(path).expect("the file")
}

#[test]
fn on_name_only_and_off_write_skill_overrides_to_the_local_file_and_nothing_else() {
    let at = places();
    write(
        &at.local_file(),
        r#"{"permissions":{"allow":["Read"]},"skillOverrides":{"release-check":"user-invocable-only","tidy-notes":"off"},"model":"opus"}"#,
    );
    let configuration = configuration(&at);

    configuration
        .set_skill_state(Some(&at.project), "release-check", SkillState::NameOnly)
        .expect("written");
    configuration
        .set_skill_state(Some(&at.project), "dataviz", SkillState::Off)
        .expect("written");
    configuration
        .set_skill_state(Some(&at.project), "tidy-notes", SkillState::On)
        .expect("written");

    assert_eq!(
        read(&at.local_file()),
        r#"{
  "permissions": {
    "allow": [
      "Read"
    ]
  },
  "skillOverrides": {
    "release-check": "name-only",
    "tidy-notes": "on",
    "dataviz": "off"
  },
  "model": "opus"
}
"#
    );
    assert!(!at.user_file().exists());
    assert!(!at.project_file().exists());
}

#[test]
fn in_the_playground_the_persons_own_file_is_written_made_with_its_folder() {
    let at = places();
    fs::remove_dir_all(at.home.join(".claude")).expect("no configuration folder yet");

    configuration(&at)
        .set_skill_state(None, "tidy-notes", SkillState::NameOnly)
        .expect("written");

    assert_eq!(
        read(&at.user_file()),
        "{\n  \"skillOverrides\": {\n    \"tidy-notes\": \"name-only\"\n  }\n}\n"
    );
}

#[test]
fn a_broken_file_an_odd_skill_overrides_and_a_plugins_skill_are_not_written() {
    let at = places();
    let configuration = configuration(&at);
    let broken = "{ \"skillOverrides\": ";
    write(&at.local_file(), broken);

    let written = configuration.set_skill_state(Some(&at.project), "dataviz", SkillState::Off);

    assert!(
        matches!(written, Err(SettingsWriteError::Broken(_))),
        "{written:?}"
    );
    assert_eq!(read(&at.local_file()), broken);

    let odd = r#"{"skillOverrides":["dataviz"]}"#;
    write(&at.local_file(), odd);
    let written = configuration.set_skill_state(Some(&at.project), "dataviz", SkillState::Off);

    assert!(
        matches!(written, Err(SettingsWriteError::Broken(_))),
        "{written:?}"
    );
    assert_eq!(read(&at.local_file()), odd);

    fs::remove_file(at.local_file()).expect("no local file");
    let written = configuration.set_skill_state(Some(&at.project), "greet:hello", SkillState::Off);

    assert!(
        matches!(written, Err(SettingsWriteError::NotWritten(_))),
        "{written:?}"
    );
    assert!(!at.local_file().exists());
}

/// After a skill's state changes, each running Claude Code of the project is asked to reload its
/// skills (ADR 0079), with the workspace's stand-in for Claude Code started through the
/// supervisor, as the app starts the person's `claude`.
#[cfg(any(windows, target_os = "linux"))]
#[test]
fn reload_skills_goes_to_each_running_claude_code_of_the_project_and_to_no_other() {
    use std::sync::Arc;

    use arden_agents::claude::driver::ClaudeDriver;
    use arden_agents::claude::launch::ProgramLauncher;
    use arden_agents::demo::DemoDriver;
    use arden_agents::driver::Agents;
    use arden_agents::model::AgentKind;
    use arden_agents::playground;
    use arden_agents::store::SessionStore;
    use arden_process::supervisor::Supervisor;

    let at = places();
    let work = at.project.parent().expect("the work folder").to_path_buf();
    let elsewhere = work.join("other");
    let playground_folder = work.join("playground");
    fs::create_dir_all(&elsewhere).expect("another project");
    fs::create_dir_all(&playground_folder).expect("a Playground");
    let log = work.join("stand-in.log");
    let bin = tempfile::tempdir().expect("a folder");
    fs::copy(
        env!("CARGO_BIN_EXE_claude-stand-in"),
        bin.path()
            .join(format!("claude{}", std::env::consts::EXE_SUFFIX)),
    )
    .expect("the stand-in");
    fs::write(
        bin.path().join("stand-in.json"),
        serde_json::json!({ "log": log }).to_string(),
    )
    .expect("its settings");
    let logs = tempfile::tempdir().expect("a folder");
    let supervisor = Arc::new(Supervisor::new(logs.path()).expect("a supervisor"));
    let launcher = ProgramLauncher::with_search_path(supervisor, bin.path().as_os_str().to_owned());
    let driver = Arc::new(ClaudeDriver::new(Arc::new(launcher)));
    let store = SessionStore::new(
        vec![playground::describe(&playground_folder)],
        Agents {
            demo: Arc::new(DemoDriver::instant()),
            claude: Arc::clone(&driver) as _,
        },
    );
    let project = store.open_folder(&at.project).expect("the project");
    let other = store.open_folder(&elsewhere).expect("the other project");
    for (project_id, sessions) in [(&project.id, 2), (&other.id, 1)] {
        store.trust_project(project_id).expect("trusted");
        for _ in 0..sessions {
            let session = store
                .create_session(project_id, AgentKind::Claude.into())
                .expect("a session");
            let turn = store.start_turn(&session.id, "hello").expect("a turn");
            store
                .stream_reply(&session.id, &turn, |_| true)
                .expect("answered");
        }
    }

    driver.reload_skills(Path::new(&project.path));

    // Each Claude Code reads the request on a process of its own and logs it when it does, so the
    // log is read until both have, for a few seconds at most.
    let reloads = || {
        read(&log)
            .lines()
            .filter(|line| {
                line.starts_with("read ") && line.contains(r#""subtype":"reload_skills""#)
            })
            .count()
    };
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while reloads() < 2 && std::time::Instant::now() < deadline {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert_eq!(reloads(), 2);
}
