//! Claude Code's permission rules for a project (ADR 0079): listed from every scope's settings
//! file, added to and removed from the person's own and the project's, over a home folder, a
//! managed folder and a project of their own.

use std::fs;
use std::path::{Path, PathBuf};

use arden_agents::claude::configuration::{
    ClaudeConfiguration, PermissionBehavior, PermissionRule, RuleAdded, RuleProblem, SettingsScope,
    SettingsWriteError,
};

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
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().expect("a folder")).expect("its folder");
    fs::write(path, text).expect("the file");
}

fn read(path: &Path) -> String {
    fs::read_to_string(path).expect("the file")
}

fn configuration(at: &Places) -> ClaudeConfiguration {
    ClaudeConfiguration::for_person(None, Some(&at.home))
        .expect("a configuration")
        .with_managed_folder(&at.managed)
}

fn rule(
    behavior: PermissionBehavior,
    text: &str,
    scope: SettingsScope,
    path: &Path,
) -> PermissionRule {
    PermissionRule {
        behavior,
        rule: text.to_owned(),
        scope,
        path: path.display().to_string(),
    }
}

#[test]
fn the_rules_of_every_scope_are_listed_by_behavior_each_with_its_file() {
    use PermissionBehavior::{Allow, Ask, Deny};
    use SettingsScope::{Local, Managed, Project, User};
    let at = places();
    write(
        &at.user_file(),
        r#"{ "permissions": { "allow": ["Read"], "deny": ["WebFetch"] } }"#,
    );
    write(
        &at.project_file(),
        r#"{ "permissions": { "ask": ["Bash(git push:*)"], "allow": ["Bash(npm test)"] } }"#,
    );
    write(
        &at.local_file(),
        r#"{ "model": "opus", "permissions": { "allow": ["Edit(src/**)", 42] } }"#,
    );
    let managed = at.managed.join("managed-settings.json");
    let drop_in = at
        .managed
        .join("managed-settings.d")
        .join("10-security.json");
    write(
        &managed,
        r#"{ "permissions": { "deny": ["Bash(curl:*)"] } }"#,
    );
    write(
        &drop_in,
        r#"{ "permissions": { "deny": ["Read(./.env)"] } }"#,
    );

    let rules = configuration(&at).permission_rules(Some(&at.project));

    assert_eq!(
        rules.rules,
        [
            rule(Allow, "Read", User, &at.user_file()),
            rule(Allow, "Bash(npm test)", Project, &at.project_file()),
            rule(Allow, "Edit(src/**)", Local, &at.local_file()),
            rule(Ask, "Bash(git push:*)", Project, &at.project_file()),
            rule(Deny, "WebFetch", User, &at.user_file()),
            rule(Deny, "Bash(curl:*)", Managed, &managed),
            rule(Deny, "Read(./.env)", Managed, &drop_in),
        ]
    );
    assert!(rules.broken.is_empty());
}

#[test]
fn a_rule_a_file_lists_twice_in_one_list_is_listed_once() {
    use PermissionBehavior::{Allow, Deny};
    let at = places();
    write(
        &at.user_file(),
        r#"{ "permissions": { "allow": ["Read", "Grep", "Read"], "deny": ["Read"] } }"#,
    );
    write(
        &at.project_file(),
        r#"{ "permissions": { "allow": ["Read"] } }"#,
    );

    let rules = configuration(&at).permission_rules(Some(&at.project));

    assert_eq!(
        rules.rules,
        [
            rule(Allow, "Read", SettingsScope::User, &at.user_file()),
            rule(Allow, "Grep", SettingsScope::User, &at.user_file()),
            rule(Allow, "Read", SettingsScope::Project, &at.project_file()),
            rule(Deny, "Read", SettingsScope::User, &at.user_file()),
        ]
    );
}

#[test]
fn a_rule_added_for_you_in_this_project_creates_the_local_file_and_its_folder() {
    let at = places();

    let added = configuration(&at).add_permission_rule(
        Some(&at.project),
        PermissionBehavior::Allow,
        "Bash(npm test)",
        SettingsScope::Local,
    );

    assert_eq!(added.expect("written"), RuleAdded::Added);
    assert_eq!(
        read(&at.local_file()),
        "{\n  \"permissions\": {\n    \"allow\": [\n      \"Bash(npm test)\"\n    ]\n  }\n}\n"
    );
}

#[test]
fn adding_a_rule_keeps_every_other_key_and_its_place() {
    let at = places();
    write(
        &at.user_file(),
        r#"{
    "model": "opus",
    "permissions": { "deny": ["WebFetch"], "defaultMode": "acceptEdits", "allow": ["Read"] },
    "env": { "ZED": "1", "ALPHA": "2" },
    "cleanupPeriodDays": 30
}"#,
    );

    let added = configuration(&at).add_permission_rule(
        Some(&at.project),
        PermissionBehavior::Allow,
        "Grep",
        SettingsScope::User,
    );

    assert_eq!(added.expect("written"), RuleAdded::Added);
    assert_eq!(
        read(&at.user_file()),
        r#"{
  "model": "opus",
  "permissions": {
    "deny": [
      "WebFetch"
    ],
    "defaultMode": "acceptEdits",
    "allow": [
      "Read",
      "Grep"
    ]
  },
  "env": {
    "ZED": "1",
    "ALPHA": "2"
  },
  "cleanupPeriodDays": 30
}
"#
    );
}

#[test]
fn a_rule_already_in_that_list_and_file_is_not_added_twice() {
    let at = places();
    let before =
        "{\n  \"permissions\": {\n    \"ask\": [\n      \"Bash(git push:*)\"\n    ]\n  }\n}";
    write(&at.project_file(), before);

    let added = configuration(&at).add_permission_rule(
        Some(&at.project),
        PermissionBehavior::Ask,
        "Bash(git push:*)",
        SettingsScope::Project,
    );

    assert_eq!(added.expect("read"), RuleAdded::AlreadyThere);
    assert_eq!(read(&at.project_file()), before);
}

#[test]
fn a_file_that_does_not_parse_or_whose_permissions_are_not_an_object_is_never_written() {
    let at = places();
    let broken = "{ \"permissions\": { \"allow\": [\"Read\"] ";
    let odd = "{ \"permissions\": [\"Read\"] }";
    write(&at.local_file(), broken);
    write(&at.user_file(), odd);
    let configuration = configuration(&at);

    let into_broken = configuration.add_permission_rule(
        Some(&at.project),
        PermissionBehavior::Allow,
        "Grep",
        SettingsScope::Local,
    );
    let into_odd = configuration.add_permission_rule(
        Some(&at.project),
        PermissionBehavior::Allow,
        "Grep",
        SettingsScope::User,
    );

    assert!(matches!(into_broken, Err(SettingsWriteError::Broken(_))));
    assert!(matches!(into_odd, Err(SettingsWriteError::Broken(_))));
    assert_eq!(read(&at.local_file()), broken);
    assert_eq!(read(&at.user_file()), odd);
    let listed = configuration.permission_rules(Some(&at.project));
    assert_eq!(listed.broken.len(), 1);
    assert_eq!(listed.broken[0].path, at.local_file().display().to_string());
}

#[test]
fn managed_settings_and_a_project_file_with_no_project_are_never_written() {
    let at = places();
    let managed = at.managed.join("managed-settings.json");
    write(&managed, "{}");
    let configuration = configuration(&at);

    let into_managed = configuration.add_permission_rule(
        Some(&at.project),
        PermissionBehavior::Deny,
        "WebFetch",
        SettingsScope::Managed,
    );
    let with_no_project = configuration.add_permission_rule(
        None,
        PermissionBehavior::Allow,
        "Grep",
        SettingsScope::Project,
    );

    assert!(matches!(
        into_managed,
        Err(SettingsWriteError::NotWritten(_))
    ));
    assert!(matches!(
        with_no_project,
        Err(SettingsWriteError::NotWritten(_))
    ));
    assert_eq!(read(&managed), "{}");
    assert!(!at.project_file().exists());
}

#[test]
fn a_malformed_rule_is_refused_with_why_and_nothing_is_written() {
    let at = places();
    let configuration = configuration(&at);
    let add = |rule: &str| {
        configuration
            .add_permission_rule(None, PermissionBehavior::Deny, rule, SettingsScope::User)
            .expect("no file to break")
    };
    let refused = |problem| RuleAdded::Refused { problem };

    assert_eq!(add(""), refused(RuleProblem::Empty));
    assert_eq!(add("   "), refused(RuleProblem::Empty));
    assert_eq!(add("(npm test)"), refused(RuleProblem::NoToolName));
    assert_eq!(add("Bash npm"), refused(RuleProblem::ToolName));
    assert_eq!(add("Read.exe"), refused(RuleProblem::ToolName));
    assert_eq!(add("Read)"), refused(RuleProblem::ToolName));
    assert_eq!(add("Bash(npm test"), refused(RuleProblem::NotClosed));
    assert_eq!(add("Bash(npm) test"), refused(RuleProblem::NotClosed));
    assert_eq!(add("Bash()"), refused(RuleProblem::NoContent));
    assert!(!at.user_file().exists());
}

#[test]
fn a_rule_is_a_tool_or_a_tool_with_content_closed_by_the_last_bracket() {
    let at = places();
    let configuration = configuration(&at);
    let add = |rule: &str| {
        configuration
            .add_permission_rule(None, PermissionBehavior::Allow, rule, SettingsScope::User)
            .expect("written")
    };

    for rule in [
        "Read",
        "  WebSearch  ",
        "Bash(npm run test:*)",
        "Bash(echo (hi))",
        "Edit(src/**/*.rs)",
        "mcp__desktop-commander__read_file",
        "mcp__github__*",
        "plugin:formatter:fmt",
    ] {
        assert_eq!(add(rule), RuleAdded::Added, "{rule}");
    }
    let listed: Vec<String> = configuration
        .permission_rules(None)
        .rules
        .into_iter()
        .map(|rule| rule.rule)
        .collect();
    assert_eq!(
        listed,
        [
            "Read",
            "WebSearch",
            "Bash(npm run test:*)",
            "Bash(echo (hi))",
            "Edit(src/**/*.rs)",
            "mcp__desktop-commander__read_file",
            "mcp__github__*",
            "plugin:formatter:fmt",
        ]
    );
}

#[test]
fn a_removed_rule_leaves_its_file_and_every_other_key_stays() {
    let at = places();
    write(
        &at.local_file(),
        r#"{"permissions":{"allow":["Read","Bash(npm test)","Grep"],"deny":["Bash(npm test)"]},"model":"opus"}"#,
    );

    configuration(&at)
        .remove_permission_rule(
            Some(&at.project),
            PermissionBehavior::Allow,
            "Bash(npm test)",
            &at.local_file(),
        )
        .expect("written");

    assert_eq!(
        read(&at.local_file()),
        r#"{
  "permissions": {
    "allow": [
      "Read",
      "Grep"
    ],
    "deny": [
      "Bash(npm test)"
    ]
  },
  "model": "opus"
}
"#
    );
}

#[test]
fn a_rule_is_removed_only_from_a_settings_file_of_the_project_that_is_not_managed() {
    let at = places();
    let managed = at.managed.join("managed-settings.json");
    let elsewhere = at.home.join("elsewhere.json");
    let rules = r#"{"permissions":{"deny":["WebFetch"]}}"#;
    write(&managed, rules);
    write(&elsewhere, rules);
    let configuration = configuration(&at);
    let remove = |path: &Path| {
        configuration.remove_permission_rule(
            Some(&at.project),
            PermissionBehavior::Deny,
            "WebFetch",
            path,
        )
    };

    assert!(matches!(
        remove(&managed),
        Err(SettingsWriteError::NotWritten(_))
    ));
    assert!(matches!(
        remove(&elsewhere),
        Err(SettingsWriteError::NotWritten(_))
    ));
    assert_eq!(read(&managed), rules);
    assert_eq!(read(&elsewhere), rules);
}

#[test]
fn in_a_repository_a_rule_for_you_in_this_project_goes_where_claude_code_reads_the_local_file() {
    let at = places();
    let repository = at.project.parent().expect("a folder").to_path_buf();
    fs::create_dir_all(repository.join(".git")).expect("a repository");
    let configuration = configuration(&at);

    configuration
        .add_permission_rule(
            Some(&at.project),
            PermissionBehavior::Allow,
            "Bash(cargo test)",
            SettingsScope::Local,
        )
        .expect("written");

    // On Windows it stays beside the project file; on Linux it is at the repository's root.
    let expected = if cfg!(windows) {
        at.local_file()
    } else {
        repository.join(".claude").join("settings.local.json")
    };
    assert_eq!(
        configuration.permission_rules(Some(&at.project)).rules,
        [rule(
            PermissionBehavior::Allow,
            "Bash(cargo test)",
            SettingsScope::Local,
            &expected
        )]
    );
}
