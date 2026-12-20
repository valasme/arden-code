//! Claude Code's permission rules for a project (ADR 0079): the allow, ask and deny lists of every
//! scope's settings file.

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use specta::Type;

use super::ClaudeConfiguration;
use super::settings::{BrokenSettingsFile, SettingsScope, SettingsWriteError};

/// Which list a permission rule is in: what Claude Code does when a tool use matches it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PermissionBehavior {
    /// It runs without asking.
    Allow,
    /// It asks first.
    Ask,
    /// It never runs.
    Deny,
}

impl PermissionBehavior {
    /// Allow, ask and deny, in the order they are listed.
    const ALL: [Self; 3] = [Self::Allow, Self::Ask, Self::Deny];

    /// The key of its list in a settings file's `permissions`.
    const fn key(self) -> &'static str {
        match self {
            Self::Allow => "allow",
            Self::Ask => "ask",
            Self::Deny => "deny",
        }
    }
}

/// One permission rule, in the list of its behavior in one settings file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PermissionRule {
    pub behavior: PermissionBehavior,
    /// The rule as the file has it, such as `Bash(npm test)`.
    pub rule: String,
    pub scope: SettingsScope,
    pub path: String,
}

/// What the Permissions tab shows for a project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PermissionRules {
    /// The allow rules, then the ask and the deny ones; within each, the user, project, local and
    /// managed files', each in the order its file gives.
    pub rules: Vec<PermissionRule>,
    pub broken: Vec<BrokenSettingsFile>,
}

/// The rules of a settings file's list for `behavior`: its texts, each once, since a rule the
/// list has twice is one rule. What is not text is skipped, as Claude Code skips it.
fn rules_in(settings: &Map<String, Value>, behavior: PermissionBehavior) -> Vec<&str> {
    let mut rules: Vec<&str> = Vec::new();
    let listed = settings
        .get("permissions")
        .and_then(|permissions| permissions.get(behavior.key()))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str);
    for rule in listed {
        if !rules.contains(&rule) {
            rules.push(rule);
        }
    }
    rules
}

impl ClaudeConfiguration {
    /// The permission rules Claude Code reads in `project`, or with none only the person's own
    /// (ADR 0079), from the user, project, local and managed settings files, each with its file.
    /// A settings file that does not parse is listed as broken, and the others' rules still are.
    #[must_use]
    pub fn permission_rules(&self, project: Option<&Path>) -> PermissionRules {
        let (read, broken) = self.read_settings_files(project);
        let rules = PermissionBehavior::ALL
            .into_iter()
            .flat_map(|behavior| {
                read.iter().flat_map(move |file| {
                    rules_in(&file.settings, behavior)
                        .into_iter()
                        .map(move |rule| PermissionRule {
                            behavior,
                            rule: rule.to_owned(),
                            scope: file.scope,
                            path: file.path.clone(),
                        })
                })
            })
            .collect();
        PermissionRules { rules, broken }
    }
}

/// What became of a rule to add.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RuleAdded {
    /// It is in the list now.
    Added,
    /// It was in that list and file already, and is not added twice.
    AlreadyThere,
    /// It is not a rule Claude Code reads, and is not added.
    Refused { problem: RuleProblem },
}

/// Why a rule is not one Claude Code reads (ADR 0079, ADR 0081).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RuleProblem {
    /// There is nothing but spaces.
    Empty,
    /// It starts with `(`, with no tool before it.
    NoToolName,
    /// The tool's name has something other than letters, digits, `_`, `-`, `:` and `*`.
    ToolName,
    /// It has a `(` and does not end with the `)` that closes it.
    NotClosed,
    /// Its brackets hold nothing.
    NoContent,
}

/// Whether `rule` is `Tool` or `Tool(content)`, the content closed by the last `)`, the tool's
/// name of letters, digits, `_`, `-`, `:` and `*` (ADR 0079, ADR 0081). Whether the tool exists is
/// not checked.
fn check(rule: &str) -> Result<(), RuleProblem> {
    if rule.is_empty() {
        return Err(RuleProblem::Empty);
    }
    let (tool, content) = match rule.split_once('(') {
        Some((tool, rest)) => (
            tool,
            Some(rest.strip_suffix(')').ok_or(RuleProblem::NotClosed)?),
        ),
        None => (rule, None),
    };
    if tool.is_empty() {
        return Err(RuleProblem::NoToolName);
    }
    let named = |letter: char| letter.is_ascii_alphanumeric() || "_-:*".contains(letter);
    if !tool.chars().all(named) {
        return Err(RuleProblem::ToolName);
    }
    if content == Some("") {
        return Err(RuleProblem::NoContent);
    }
    Ok(())
}

/// The list for `behavior` in `settings`, made when it is not there. Why not, when `permissions`
/// or the list is not in the shape Claude Code reads.
fn list_mut(
    settings: &mut Map<String, Value>,
    behavior: PermissionBehavior,
) -> Result<&mut Vec<Value>, String> {
    let Value::Object(permissions) = settings
        .entry("permissions")
        .or_insert_with(|| Value::Object(Map::new()))
    else {
        return Err("its permissions are not a JSON object".to_owned());
    };
    let key = behavior.key();
    let Value::Array(list) = permissions
        .entry(key)
        .or_insert_with(|| Value::Array(Vec::new()))
    else {
        return Err(format!("its permissions.{key} is not a list"));
    };
    Ok(list)
}

impl ClaudeConfiguration {
    /// Adds `rule` to the list for `behavior` in the settings file of `scope` in `project`, or with
    /// none of the person (ADR 0079). Only that list changes.
    ///
    /// # Errors
    ///
    /// A file that does not parse, or whose permissions are not in Claude Code's shape, is not
    /// written: `Broken`. Managed settings, a project's file with no project, and a file that
    /// could not be written: `NotWritten`.
    pub fn add_permission_rule(
        &self,
        project: Option<&Path>,
        behavior: PermissionBehavior,
        rule: &str,
        scope: SettingsScope,
    ) -> Result<RuleAdded, SettingsWriteError> {
        let rule = rule.trim();
        if let Err(problem) = check(rule) {
            return Ok(RuleAdded::Refused { problem });
        }
        let file = self
            .settings_file_for(project, scope)
            .ok_or_else(|| SettingsWriteError::NotWritten(no_file_for(scope).to_owned()))?;
        let added = file.change(|settings| {
            let list = list_mut(settings, behavior)?;
            if list.iter().any(|listed| listed.as_str() == Some(rule)) {
                return Ok(false);
            }
            list.push(Value::from(rule));
            Ok(true)
        })?;
        Ok(if added {
            RuleAdded::Added
        } else {
            RuleAdded::AlreadyThere
        })
    }

    /// Takes `rule` out of the list for `behavior` in the settings file at `path`, one of
    /// `project`'s, or with none of the person's (ADR 0079). Only that list changes; a file
    /// without the rule is left as it is.
    ///
    /// # Errors
    ///
    /// A file that does not parse is not written: `Broken`. A managed file, one that is not a
    /// settings file of the project, and one that could not be written: `NotWritten`.
    pub fn remove_permission_rule(
        &self,
        project: Option<&Path>,
        behavior: PermissionBehavior,
        rule: &str,
        path: &Path,
    ) -> Result<(), SettingsWriteError> {
        let file = self.settings_file_at(project, path).ok_or_else(|| {
            SettingsWriteError::NotWritten("not a settings file of the project".to_owned())
        })?;
        file.change(|settings| {
            let list = settings
                .get_mut("permissions")
                .and_then(|permissions| permissions.get_mut(behavior.key()))
                .and_then(Value::as_array_mut);
            let Some(list) = list else {
                return Ok(false);
            };
            let before = list.len();
            list.retain(|listed| listed.as_str() != Some(rule));
            Ok(list.len() != before)
        })?;
        Ok(())
    }
}

/// Why there is no file of `scope` to write.
const fn no_file_for(scope: SettingsScope) -> &'static str {
    match scope {
        SettingsScope::Managed => "managed settings are never written",
        _ => "there is no project for that file",
    }
}
