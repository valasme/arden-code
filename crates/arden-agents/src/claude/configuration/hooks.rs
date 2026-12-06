//! The hooks Claude Code runs in a project (ADR 0079): those of every scope's settings file and of
//! the installed plugins it loads there, read only. Arden Code's own hook, for side questions, is
//! a session's and in no file, so it is never among them.

use std::path::Path;

use serde::Serialize;
use serde_json::{Map, Value};
use specta::Type;

use super::ClaudeConfiguration;
use super::settings::{SettingsContent, SettingsScope, without_dots};
use crate::claude::plugins::EnabledPlugin;

/// What a hook runs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum HookHandler {
    /// A command in a shell.
    Command { command: String },
    /// A request to an address.
    Http { url: String },
    /// A tool of an MCP server.
    McpTool { server: String, tool: String },
    /// A prompt a model answers.
    Prompt { prompt: String },
    /// A subagent given a prompt.
    Agent { prompt: String },
    /// A kind Arden Code does not know, by the name the file gives it.
    Other { name: String },
}

/// Where a hook comes from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum HookOrigin {
    /// A settings file of one scope, which Open file opens.
    SettingsFile { scope: SettingsScope, path: String },
    /// An installed plugin, by its name.
    Plugin { name: String },
}

/// One hook: the event it runs at, the matcher that narrows it, what it runs and where it comes
/// from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Hook {
    pub event: String,
    /// None when it matches everything: absent, empty or `*`.
    pub matcher: Option<String>,
    pub handler: HookHandler,
    pub origin: HookOrigin,
    /// Whether Claude Code runs it: not when a setting of `Hooks::stops` stops it.
    pub runs: bool,
}

/// A setting that stops hooks from running.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum HooksSetting {
    /// `disableAllHooks`, set to `true`.
    DisableAllHooks,
    /// `allowManagedHooksOnly`, set to `true` in managed settings.
    AllowManagedHooksOnly,
}

/// Which hooks a setting stops.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum StoppedHooks {
    /// Every hook, the managed ones included.
    All,
    /// The user, project, local and plugin hooks. Managed hooks, and those of plugins managed
    /// settings turn on, still run.
    AllButManaged,
}

/// A setting that stops hooks, with the settings file whose value applies.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HooksStop {
    pub setting: HooksSetting,
    pub stops: StoppedHooks,
    pub scope: SettingsScope,
    pub path: String,
}

/// A settings file that is there and does not parse, which Claude Code skips.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BrokenSettingsFile {
    pub scope: SettingsScope,
    pub path: String,
    /// Why, as the parser says.
    pub why: String,
}

/// What the Hooks tab shows for a project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Hooks {
    /// By event, in the order Claude Code's documentation lists them; within one, the user,
    /// project, local and managed files', then the plugins', each in the order its file gives.
    pub hooks: Vec<Hook>,
    pub broken: Vec<BrokenSettingsFile>,
    /// Whether the installed plugins' hooks are among them: not when Claude Code could not say
    /// which plugins it loads.
    pub plugins_listed: bool,
    /// The settings that stop hooks; none when every hook listed runs.
    pub stops: Vec<HooksStop>,
}

/// A settings file that is there and parses, with its settings.
struct ReadFile {
    scope: SettingsScope,
    path: String,
    settings: Map<String, Value>,
}

/// The values `files` of `scope` give the boolean setting at `key` (a key, then one inside it),
/// each with its file, in order. A value that is not a boolean is none, as Claude Code drops it.
fn boolean_values<'a>(
    files: &'a [ReadFile],
    scope: SettingsScope,
    key: &[&str],
) -> impl Iterator<Item = (&'a ReadFile, bool)> {
    files
        .iter()
        .filter(move |file| file.scope == scope)
        .filter_map(move |file| {
            let (first, inside) = key.split_first()?;
            let value = inside
                .iter()
                .try_fold(file.settings.get(*first)?, |value, key| value.get(key))?;
            value.as_bool().map(|value| (file, value))
        })
}

/// The managed value of the boolean setting at `key`, with its file: the last managed file's that
/// sets it, as Claude Code merges them in order.
fn managed_value<'a>(files: &'a [ReadFile], key: &[&str]) -> Option<(&'a ReadFile, bool)> {
    boolean_values(files, SettingsScope::Managed, key).last()
}

/// The value of the boolean setting `key` that applies, with its file, as Claude Code takes it:
/// the managed value; else the first local file's, then the project's, then the user's.
fn applied<'a>(files: &'a [ReadFile], key: &str) -> Option<(&'a ReadFile, bool)> {
    managed_value(files, &[key]).or_else(|| {
        [
            SettingsScope::Local,
            SettingsScope::Project,
            SettingsScope::User,
        ]
        .into_iter()
        .find_map(|scope| boolean_values(files, scope, &[key]).next())
    })
}

/// Whether managed settings turn on the plugin `id` in `enabledPlugins`, which keeps its hooks
/// running where only the organization's run.
fn turned_on_by_managed(files: &[ReadFile], id: &str) -> bool {
    managed_value(files, &["enabledPlugins", id]).is_some_and(|(_, on)| on)
}

/// A setting that stops hooks, in `file`.
fn stop(setting: HooksSetting, stops: StoppedHooks, file: &ReadFile) -> HooksStop {
    HooksStop {
        setting,
        stops,
        scope: file.scope,
        path: file.path.clone(),
    }
}

/// The settings among `files` that stop hooks: `disableAllHooks`, then `allowManagedHooksOnly`,
/// which counts only in managed settings.
fn stops(files: &[ReadFile]) -> Vec<HooksStop> {
    let mut stops = Vec::new();
    if let Some((file, true)) = applied(files, "disableAllHooks") {
        let reach = if file.scope == SettingsScope::Managed {
            StoppedHooks::All
        } else {
            StoppedHooks::AllButManaged
        };
        stops.push(stop(HooksSetting::DisableAllHooks, reach, file));
    }
    if let Some((file, true)) = managed_value(files, &["allowManagedHooksOnly"]) {
        stops.push(stop(
            HooksSetting::AllowManagedHooksOnly,
            StoppedHooks::AllButManaged,
            file,
        ));
    }
    stops
}

/// Claude Code's hook events, in the order its documentation lists them, from a session's start
/// to its end.
const EVENTS: &[&str] = &[
    "SessionStart",
    "Setup",
    "UserPromptSubmit",
    "UserPromptExpansion",
    "PreSkillShellCommand",
    "PreToolUse",
    "PermissionRequest",
    "PermissionDenied",
    "PostToolUse",
    "PostToolUseFailure",
    "PostToolBatch",
    "Notification",
    "MessageDisplay",
    "SubagentStart",
    "SubagentStop",
    "TaskCreated",
    "TaskCompleted",
    "Stop",
    "StopFailure",
    "TeammateIdle",
    "InstructionsLoaded",
    "ConfigChange",
    "CwdChanged",
    "DirectoryAdded",
    "FileChanged",
    "WorktreeCreate",
    "WorktreeRemove",
    "PreCompact",
    "PostCompact",
    "PreModelSwitch",
    "PostModelSwitch",
    "Elicitation",
    "ElicitationResult",
    "SessionEnd",
];

/// Where an event is listed: the known ones in their order, then the others by name.
fn event_order(event: &str) -> (usize, String) {
    EVENTS.iter().position(|known| *known == event).map_or_else(
        || (EVENTS.len(), event.to_owned()),
        |at| (at, String::new()),
    )
}

/// What one handler of a matcher group runs. None for one without what its type needs, which
/// Claude Code does not run.
fn handler(value: &Value) -> Option<HookHandler> {
    let text = |key: &str| value.get(key).and_then(Value::as_str).map(str::to_owned);
    Some(match value.get("type").and_then(Value::as_str)? {
        "command" => HookHandler::Command {
            command: text("command")?,
        },
        "http" => HookHandler::Http { url: text("url")? },
        "mcp_tool" => HookHandler::McpTool {
            server: text("server")?,
            tool: text("tool")?,
        },
        "prompt" => HookHandler::Prompt {
            prompt: text("prompt")?,
        },
        "agent" => HookHandler::Agent {
            prompt: text("prompt")?,
        },
        other => HookHandler::Other {
            name: other.to_owned(),
        },
    })
}

/// The hooks of an event map, `{ "PreToolUse": [{ "matcher": …, "hooks": [handler, …] }] }`, as
/// coming from `origin`, and run or not. What is not in that shape is skipped.
fn hooks_of(events: &Value, origin: &HookOrigin, runs: bool) -> Vec<Hook> {
    let Some(events) = events.as_object() else {
        return Vec::new();
    };
    let mut hooks = Vec::new();
    for (event, groups) in events {
        for group in groups.as_array().into_iter().flatten() {
            let matcher = group
                .get("matcher")
                .and_then(Value::as_str)
                .filter(|matcher| !matcher.is_empty() && *matcher != "*");
            let handlers = group.get("hooks").and_then(Value::as_array);
            for handler in handlers.into_iter().flatten().filter_map(handler) {
                hooks.push(Hook {
                    event: event.clone(),
                    matcher: matcher.map(str::to_owned),
                    handler,
                    origin: origin.clone(),
                    runs,
                });
            }
        }
    }
    hooks
}

/// The event map of a hooks file, `{ "hooks": { … } }`, as a plugin keeps one.
fn hooks_file(path: &Path) -> Option<Value> {
    let text = std::fs::read_to_string(path).ok()?;
    let mut value: Value = serde_json::from_str(&text).ok()?;
    value.get_mut("hooks").map(Value::take)
}

/// The event maps a plugin declares: its `hooks/hooks.json`, then what its manifest's `hooks`
/// adds, a file in the plugin, an event map or a list of either. A file that does not parse is
/// skipped: the Plugins page shows the plugin's load errors.
fn plugin_event_maps(plugin: &Path) -> Vec<Value> {
    let default = plugin.join("hooks").join("hooks.json");
    let mut maps: Vec<Value> = hooks_file(&default).into_iter().collect();
    let manifest = std::fs::read_to_string(plugin.join(".claude-plugin").join("plugin.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok());
    let declared =
        match manifest.and_then(|mut manifest| manifest.get_mut("hooks").map(Value::take)) {
            Some(Value::Array(entries)) => entries,
            Some(entry) => vec![entry],
            None => Vec::new(),
        };
    for entry in declared {
        match entry {
            Value::String(path) => {
                let file = without_dots(&plugin.join(&path));
                let inside = Path::new(&path).is_relative() && file.starts_with(plugin);
                if inside && file != default {
                    maps.extend(hooks_file(&file));
                }
            }
            map @ Value::Object(_) => maps.push(map),
            _ => {}
        }
    }
    maps
}

impl ClaudeConfiguration {
    /// The hooks Claude Code runs in `project`, or with none only the person's own (ADR 0079):
    /// those of the user, project, local and managed settings files, and of the `plugins` it
    /// loads there, when it said which. A settings file that does not parse is listed as broken,
    /// and the others' hooks still are. Where two local files both have `hooks`, the first's,
    /// the repository root's, apply. A hook that `disableAllHooks` or `allowManagedHooksOnly`
    /// stops is still listed, as one Claude Code does not run, and the setting with its file is
    /// named.
    #[must_use]
    pub fn hooks(&self, project: Option<&Path>, plugins: Option<&[EnabledPlugin]>) -> Hooks {
        let mut files = Vec::new();
        let mut broken = Vec::new();
        for file in self.settings_files(project) {
            let path = file.path.display().to_string();
            match file.read() {
                SettingsContent::Missing => {}
                SettingsContent::Broken(why) => broken.push(BrokenSettingsFile {
                    scope: file.scope,
                    path,
                    why,
                }),
                SettingsContent::Read(settings) => files.push(ReadFile {
                    scope: file.scope,
                    path,
                    settings,
                }),
            }
        }
        let stops = stops(&files);
        // Whether a hook runs, by whether it is the organization's: a managed one, or one of a
        // plugin managed settings turn on.
        let runs = |organizations: bool| {
            stops
                .iter()
                .all(|stop| stop.stops == StoppedHooks::AllButManaged && organizations)
        };
        let mut hooks = Vec::new();
        let mut local_hooks = false;
        for file in &files {
            let Some(events) = file.settings.get("hooks") else {
                continue;
            };
            if file.scope == SettingsScope::Local {
                if local_hooks {
                    continue;
                }
                local_hooks = true;
            }
            let origin = HookOrigin::SettingsFile {
                scope: file.scope,
                path: file.path.clone(),
            };
            hooks.extend(hooks_of(
                events,
                &origin,
                runs(file.scope == SettingsScope::Managed),
            ));
        }
        for plugin in plugins.unwrap_or_default() {
            let origin = HookOrigin::Plugin {
                name: plugin.name.clone(),
            };
            for events in plugin_event_maps(&plugin.folder) {
                hooks.extend(hooks_of(
                    &events,
                    &origin,
                    runs(turned_on_by_managed(&files, &plugin.id)),
                ));
            }
        }
        hooks.sort_by_cached_key(|hook| event_order(&hook.event));
        Hooks {
            hooks,
            broken,
            plugins_listed: plugins.is_some(),
            stops,
        }
    }
}
