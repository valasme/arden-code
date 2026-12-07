//! The hooks of the Claude Code page (ADR 0079): those in the settings files of every scope and in
//! the installed plugins Claude Code loads, over a home folder, a managed folder, a project and
//! plugins of their own.

use std::fs;
use std::path::{Path, PathBuf};

use arden_agents::claude::configuration::{
    ClaudeConfiguration, Hook, HookHandler, HookOrigin, Hooks, HooksSetting, HooksStop,
    SettingsScope, StoppedHooks,
};
use arden_agents::claude::plugins::EnabledPlugin;
use serde_json::{Value, json};

/// A home folder with Claude Code's configuration in `.claude`, a managed folder, a project and a
/// folder for plugins, each in a folder of their own.
struct Places {
    _root: tempfile::TempDir,
    home: PathBuf,
    managed: PathBuf,
    project: PathBuf,
    plugins: PathBuf,
}

fn places() -> Places {
    let root = tempfile::tempdir().expect("a folder");
    let home = root.path().join("home");
    let managed = root.path().join("managed");
    let project = root.path().join("billing-api");
    let plugins = root.path().join("plugins");
    for folder in [&home, &managed, &project, &plugins] {
        fs::create_dir_all(folder).expect("a folder");
    }
    Places {
        home,
        managed,
        project,
        plugins,
        _root: root,
    }
}

impl Places {
    fn configuration(&self) -> ClaudeConfiguration {
        ClaudeConfiguration::for_person(None, Some(&self.home))
            .expect("a configuration")
            .with_managed_folder(&self.managed)
    }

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

fn write_json(path: &Path, value: &Value) {
    write(path, &serde_json::to_string_pretty(value).expect("JSON"));
}

/// Sets `key` to `value` in the settings file at `path`, keeping what else it holds.
fn set(path: &Path, key: &str, value: Value) {
    let mut settings: Value = fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_else(|| json!({}));
    settings[key] = value;
    write_json(path, &settings);
}

/// Settings holding `hooks` for `event`: one matcher group with `matcher`, when given, and these
/// handlers.
fn hooks_for(event: &str, matcher: Option<&str>, handlers: &[Value]) -> Value {
    let mut group = json!({ "hooks": handlers });
    if let Some(matcher) = matcher {
        group["matcher"] = json!(matcher);
    }
    json!({ event: [group] })
}

fn command(text: &str) -> Value {
    json!({ "type": "command", "command": text })
}

fn from_file(scope: SettingsScope, path: &Path) -> HookOrigin {
    HookOrigin::SettingsFile {
        scope,
        path: path.display().to_string(),
    }
}

fn hook(event: &str, matcher: Option<&str>, handler: HookHandler, origin: HookOrigin) -> Hook {
    Hook {
        event: event.to_owned(),
        matcher: matcher.map(str::to_owned),
        handler,
        origin,
        runs: true,
    }
}

/// Where each hook Claude Code runs comes from, in the order they are listed.
fn running(hooks: &Hooks) -> Vec<HookOrigin> {
    hooks
        .hooks
        .iter()
        .filter(|hook| hook.runs)
        .map(|hook| hook.origin.clone())
        .collect()
}

fn stop(
    setting: HooksSetting,
    stops: StoppedHooks,
    scope: SettingsScope,
    path: &Path,
) -> HooksStop {
    HooksStop {
        setting,
        stops,
        scope,
        path: path.display().to_string(),
    }
}

fn run(text: &str) -> HookHandler {
    HookHandler::Command {
        command: text.to_owned(),
    }
}

/// A hook of each kind in a settings file of each scope, and one in a managed drop-in, which it
/// returns.
fn a_hook_in_every_scope(at: &Places) -> PathBuf {
    let drop_in = at.managed.join("managed-settings.d").join("10-audit.json");
    write_json(
        &at.user_file(),
        &json!({ "model": "opus", "hooks": hooks_for("Stop", None, &[command("notify-send done")]) }),
    );
    let mut project = hooks_for(
        "PreToolUse",
        Some("Bash"),
        &[
            command("./scripts/check.sh"),
            json!({ "type": "http", "url": "https://hooks.example.com/pre" }),
        ],
    );
    project["SessionStart"] = json!([{
        "matcher": "startup",
        "hooks": [{ "type": "prompt", "prompt": "Say what changed since yesterday." }]
    }]);
    write_json(&at.project_file(), &json!({ "hooks": project }));
    write_json(
        &at.local_file(),
        &json!({ "hooks": hooks_for(
            "PreToolUse",
            Some("*"),
            &[json!({ "type": "mcp_tool", "server": "scanner", "tool": "scan" })],
        ) }),
    );
    write_json(
        &at.managed.join("managed-settings.json"),
        &json!({ "hooks": hooks_for(
            "PostToolUse",
            Some("Edit|Write"),
            &[json!({ "type": "agent", "prompt": "Check the edit." })],
        ) }),
    );
    write_json(
        &drop_in,
        &json!({ "hooks": hooks_for("UserPromptSubmit", None, &[command("audit-log")]) }),
    );
    drop_in
}

#[test]
fn lists_the_hooks_of_every_scopes_settings_file_by_event_with_where_each_comes_from() {
    let at = places();
    let drop_in = a_hook_in_every_scope(&at);

    let hooks = at.configuration().hooks(Some(&at.project), Some(&[]));

    let project_file = from_file(SettingsScope::Project, &at.project_file());
    assert_eq!(
        hooks.hooks,
        [
            hook(
                "SessionStart",
                Some("startup"),
                HookHandler::Prompt {
                    prompt: "Say what changed since yesterday.".into()
                },
                project_file.clone(),
            ),
            hook(
                "UserPromptSubmit",
                None,
                run("audit-log"),
                from_file(SettingsScope::Managed, &drop_in),
            ),
            hook(
                "PreToolUse",
                Some("Bash"),
                run("./scripts/check.sh"),
                project_file.clone()
            ),
            hook(
                "PreToolUse",
                Some("Bash"),
                HookHandler::Http {
                    url: "https://hooks.example.com/pre".into()
                },
                project_file,
            ),
            hook(
                "PreToolUse",
                None,
                HookHandler::McpTool {
                    server: "scanner".into(),
                    tool: "scan".into()
                },
                from_file(SettingsScope::Local, &at.local_file()),
            ),
            hook(
                "PostToolUse",
                Some("Edit|Write"),
                HookHandler::Agent {
                    prompt: "Check the edit.".into()
                },
                from_file(
                    SettingsScope::Managed,
                    &at.managed.join("managed-settings.json")
                ),
            ),
            hook(
                "Stop",
                None,
                run("notify-send done"),
                from_file(SettingsScope::User, &at.user_file()),
            ),
        ]
    );
    assert!(hooks.broken.is_empty());
    assert!(hooks.plugins_listed);
    assert!(hooks.stops.is_empty());
}

#[test]
fn a_settings_file_that_does_not_parse_is_listed_as_broken_and_the_others_hooks_still_are() {
    let at = places();
    write_json(
        &at.user_file(),
        &json!({ "hooks": hooks_for("Stop", None, &[command("notify-send done")]) }),
    );
    write(&at.project_file(), "{ \"hooks\": { \"Stop\": [ }");
    write(&at.local_file(), "[\"not settings\"]");
    write(&at.managed.join("managed-settings.json"), "");

    let hooks = at.configuration().hooks(Some(&at.project), Some(&[]));

    assert_eq!(
        hooks.hooks,
        [hook(
            "Stop",
            None,
            run("notify-send done"),
            from_file(SettingsScope::User, &at.user_file()),
        )]
    );
    let broken: Vec<(SettingsScope, String)> = hooks
        .broken
        .iter()
        .map(|file| (file.scope, file.path.clone()))
        .collect();
    assert_eq!(
        broken,
        [
            (
                SettingsScope::Project,
                at.project_file().display().to_string()
            ),
            (SettingsScope::Local, at.local_file().display().to_string()),
        ]
    );
    assert!(
        hooks.broken[0].why.contains("line 1"),
        "{}",
        hooks.broken[0].why
    );
}

#[test]
fn skips_what_is_not_a_hook_and_names_a_kind_it_does_not_know() {
    let at = places();
    write_json(
        &at.user_file(),
        &json!({ "hooks": {
            "PreToolUse": [
                { "matcher": "", "hooks": [
                    { "type": "command" },
                    { "type": "websocket", "address": "wss://example.com" },
                    "not a handler",
                ] },
                "not a group",
            ],
            "Stop": "not a list",
        } }),
    );

    let hooks = at.configuration().hooks(None, None);

    assert_eq!(
        hooks.hooks,
        [hook(
            "PreToolUse",
            None,
            HookHandler::Other {
                name: "websocket".into()
            },
            from_file(SettingsScope::User, &at.user_file()),
        )]
    );
    assert!(!hooks.plugins_listed);
}

/// A plugin `name` of the marketplace `acme`, installed in `name` under the places' plugin folder, with `hooks/hooks.json` holding
/// `default`, when given, and a manifest whose `hooks` is `declared`, when given.
fn plugin(
    at: &Places,
    name: &str,
    default: Option<Value>,
    declared: Option<Value>,
) -> EnabledPlugin {
    let folder = at.plugins.join(name).join("1.0.0");
    fs::create_dir_all(&folder).expect("a plugin folder");
    if let Some(events) = default {
        write_json(
            &folder.join("hooks").join("hooks.json"),
            &json!({ "hooks": events }),
        );
    }
    let mut manifest = json!({ "name": name, "version": "1.0.0" });
    if let Some(declared) = declared {
        manifest["hooks"] = declared;
    }
    write_json(
        &folder.join(".claude-plugin").join("plugin.json"),
        &manifest,
    );
    EnabledPlugin {
        id: format!("{name}@acme"),
        name: name.to_owned(),
        folder,
    }
}

#[test]
fn lists_the_hooks_of_the_plugins_claude_code_loads_after_the_settings_files_by_name() {
    let at = places();
    write_json(
        &at.project_file(),
        &json!({ "hooks": hooks_for("PostToolUse", Some("Edit"), &[command("prettier --write")]) }),
    );
    let formatter = plugin(
        &at,
        "formatter",
        Some(hooks_for(
            "PostToolUse",
            Some("Write|Edit"),
            &[command("${CLAUDE_PLUGIN_ROOT}/fmt")],
        )),
        Some(json!([
            "./hooks/hooks.json",
            "./config/extra.json",
            "../outside.json",
            hooks_for("SessionStart", None, &[command("echo ready")]),
        ])),
    );
    write_json(
        &formatter.folder.join("config").join("extra.json"),
        &json!({ "hooks": hooks_for("Stop", None, &[command("echo done")]) }),
    );
    write_json(
        &formatter
            .folder
            .parent()
            .expect("a folder")
            .join("outside.json"),
        &json!({ "hooks": hooks_for("Stop", None, &[command("never listed")]) }),
    );
    let guard = plugin(
        &at,
        "guard",
        None,
        Some(hooks_for(
            "PreToolUse",
            Some("Bash"),
            &[command("guard check")],
        )),
    );
    let quiet = plugin(&at, "quiet", None, None);

    let hooks = at
        .configuration()
        .hooks(Some(&at.project), Some(&[formatter, guard, quiet]));

    let by = |name: &str| HookOrigin::Plugin { name: name.into() };
    assert_eq!(
        hooks.hooks,
        [
            hook("SessionStart", None, run("echo ready"), by("formatter")),
            hook("PreToolUse", Some("Bash"), run("guard check"), by("guard")),
            hook(
                "PostToolUse",
                Some("Edit"),
                run("prettier --write"),
                from_file(SettingsScope::Project, &at.project_file()),
            ),
            hook(
                "PostToolUse",
                Some("Write|Edit"),
                run("${CLAUDE_PLUGIN_ROOT}/fmt"),
                by("formatter"),
            ),
            hook("Stop", None, run("echo done"), by("formatter")),
        ]
    );
    assert!(hooks.plugins_listed);
}

#[test]
fn the_playground_lists_only_the_persons_own_and_the_managed_hooks() {
    let at = places();
    write_json(
        &at.user_file(),
        &json!({ "hooks": hooks_for("Stop", None, &[command("notify-send done")]) }),
    );
    write_json(
        &at.managed.join("managed-settings.json"),
        &json!({ "hooks": hooks_for("Stop", None, &[command("audit")]) }),
    );
    write_json(
        &at.project_file(),
        &json!({ "hooks": hooks_for("Stop", None, &[command("never listed")]) }),
    );

    let hooks = at.configuration().hooks(None, Some(&[]));

    assert_eq!(
        hooks.hooks,
        [
            hook(
                "Stop",
                None,
                run("notify-send done"),
                from_file(SettingsScope::User, &at.user_file()),
            ),
            hook(
                "Stop",
                None,
                run("audit"),
                from_file(
                    SettingsScope::Managed,
                    &at.managed.join("managed-settings.json")
                ),
            ),
        ]
    );
}

#[test]
#[cfg(not(windows))]
fn of_two_local_files_the_repository_roots_hooks_apply_else_the_earlier_ones() {
    let at = places();
    let root = at.project.parent().expect("a folder").join("monorepo");
    let folder = root.join("api");
    fs::create_dir_all(root.join(".git")).expect("a repository");
    let at_root = root.join(".claude").join("settings.local.json");
    let earlier = folder.join(".claude").join("settings.local.json");
    write_json(
        &at_root,
        &json!({ "hooks": hooks_for("Stop", None, &[command("from the root")]) }),
    );
    write_json(
        &earlier,
        &json!({ "hooks": hooks_for("Stop", None, &[command("from before")]) }),
    );

    let both = at.configuration().hooks(Some(&folder), Some(&[]));
    write_json(&at_root, &json!({ "model": "opus" }));
    let earlier_only = at.configuration().hooks(Some(&folder), Some(&[]));

    assert_eq!(
        both.hooks,
        [hook(
            "Stop",
            None,
            run("from the root"),
            from_file(SettingsScope::Local, &at_root)
        )]
    );
    assert_eq!(
        earlier_only.hooks,
        [hook(
            "Stop",
            None,
            run("from before"),
            from_file(SettingsScope::Local, &earlier)
        )]
    );
}

#[test]
fn disable_all_hooks_in_a_project_file_stops_all_but_the_managed_hooks_which_still_list() {
    let at = places();
    let drop_in = a_hook_in_every_scope(&at);
    set(&at.project_file(), "disableAllHooks", json!(true));

    let hooks = at.configuration().hooks(Some(&at.project), Some(&[]));

    assert_eq!(
        hooks.stops,
        [stop(
            HooksSetting::DisableAllHooks,
            StoppedHooks::AllButManaged,
            SettingsScope::Project,
            &at.project_file(),
        )]
    );
    assert_eq!(hooks.hooks.len(), 7);
    assert_eq!(
        running(&hooks),
        [
            from_file(SettingsScope::Managed, &drop_in),
            from_file(
                SettingsScope::Managed,
                &at.managed.join("managed-settings.json")
            ),
        ]
    );
}

#[test]
fn disable_all_hooks_in_managed_settings_stops_every_hook_the_managed_ones_too() {
    let at = places();
    a_hook_in_every_scope(&at);
    let managed = at.managed.join("managed-settings.json");
    set(&managed, "disableAllHooks", json!(true));

    let hooks = at.configuration().hooks(Some(&at.project), Some(&[]));

    assert_eq!(
        hooks.stops,
        [stop(
            HooksSetting::DisableAllHooks,
            StoppedHooks::All,
            SettingsScope::Managed,
            &managed,
        )]
    );
    assert_eq!(hooks.hooks.len(), 7);
    assert!(running(&hooks).is_empty());
}

#[test]
fn the_disable_all_hooks_that_applies_is_the_highest_scopes_and_of_managed_files_the_last() {
    let at = places();
    let managed = at.managed.join("managed-settings.json");
    let drop_in = at.managed.join("managed-settings.d").join("10-audit.json");
    let stops = || at.configuration().hooks(Some(&at.project), Some(&[])).stops;
    let disable = |stops: StoppedHooks, scope: SettingsScope, path: &Path| {
        [stop(HooksSetting::DisableAllHooks, stops, scope, path)]
    };

    set(&at.user_file(), "disableAllHooks", json!(true));
    set(&at.project_file(), "disableAllHooks", json!("yes"));
    assert_eq!(
        stops(),
        disable(
            StoppedHooks::AllButManaged,
            SettingsScope::User,
            &at.user_file()
        ),
        "a value that is not a boolean is none"
    );

    set(&at.project_file(), "disableAllHooks", json!(false));
    assert_eq!(stops(), [], "the project's false is over the user's true");

    set(&at.local_file(), "disableAllHooks", json!(true));
    assert_eq!(
        stops(),
        disable(
            StoppedHooks::AllButManaged,
            SettingsScope::Local,
            &at.local_file()
        ),
        "the local file's true is over the project's false"
    );

    set(&managed, "disableAllHooks", json!(true));
    assert_eq!(
        stops(),
        disable(StoppedHooks::All, SettingsScope::Managed, &managed)
    );

    set(&drop_in, "disableAllHooks", json!(false));
    assert_eq!(
        stops(),
        [],
        "a drop-in's false is over managed-settings.json's true"
    );
}

#[test]
fn allow_managed_hooks_only_stops_all_but_the_managed_hooks_and_the_plugins_managed_settings_turn_on()
 {
    let at = places();
    let drop_in = a_hook_in_every_scope(&at);
    let managed = at.managed.join("managed-settings.json");
    set(&managed, "allowManagedHooksOnly", json!(true));
    set(
        &managed,
        "enabledPlugins",
        json!({ "guard@acme": true, "formatter@elsewhere": true }),
    );
    let formatter = plugin(
        &at,
        "formatter",
        Some(hooks_for("Stop", None, &[command("fmt --check")])),
        None,
    );
    let guard = plugin(
        &at,
        "guard",
        Some(hooks_for("Stop", None, &[command("guard check")])),
        None,
    );
    let plugins = [formatter, guard];

    let hooks = at.configuration().hooks(Some(&at.project), Some(&plugins));
    set(&drop_in, "enabledPlugins", json!({ "guard@acme": false }));
    let guard_off = at.configuration().hooks(Some(&at.project), Some(&plugins));

    assert_eq!(
        hooks.stops,
        [stop(
            HooksSetting::AllowManagedHooksOnly,
            StoppedHooks::AllButManaged,
            SettingsScope::Managed,
            &managed,
        )]
    );
    assert_eq!(hooks.hooks.len(), 9);
    let managed_hooks = [
        from_file(SettingsScope::Managed, &drop_in),
        from_file(SettingsScope::Managed, &managed),
    ];
    let mut with_guard = managed_hooks.to_vec();
    with_guard.push(HookOrigin::Plugin {
        name: "guard".into(),
    });
    assert_eq!(running(&hooks), with_guard);
    assert_eq!(
        running(&guard_off),
        managed_hooks,
        "a later managed file's false for the plugin is over the earlier's true"
    );
}

#[test]
fn allow_managed_hooks_only_outside_managed_settings_stops_nothing_and_both_settings_are_named() {
    let at = places();
    a_hook_in_every_scope(&at);
    let managed = at.managed.join("managed-settings.json");
    set(&at.user_file(), "allowManagedHooksOnly", json!(true));

    let in_the_users_file = at.configuration().hooks(Some(&at.project), Some(&[]));
    set(&at.project_file(), "disableAllHooks", json!(true));
    set(&managed, "allowManagedHooksOnly", json!(true));
    let both = at.configuration().hooks(Some(&at.project), Some(&[]));

    assert_eq!(in_the_users_file.stops, []);
    assert!(in_the_users_file.hooks.iter().all(|hook| hook.runs));
    assert_eq!(
        both.stops,
        [
            stop(
                HooksSetting::DisableAllHooks,
                StoppedHooks::AllButManaged,
                SettingsScope::Project,
                &at.project_file(),
            ),
            stop(
                HooksSetting::AllowManagedHooksOnly,
                StoppedHooks::AllButManaged,
                SettingsScope::Managed,
                &managed,
            ),
        ]
    );
}
