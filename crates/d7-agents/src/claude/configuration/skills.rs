//! The skills of a project (ADR 0079): those Claude Code lists to Claude, with their source and
//! tokens, and the state the settings files' `skillOverrides` give each.

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use specta::Type;

use super::ClaudeConfiguration;
use super::settings::{
    BrokenSettingsFile, ReadSettingsFile, SettingsScope, SettingsWriteError, applied_setting,
};
use crate::claude::context::{LoadedSkills, SkillSource};

/// What Claude Code does with a skill, as `skillOverrides` says (ADR 0079).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SkillState {
    /// Listed to Claude with its description, and Claude may use it. With no override, a skill is
    /// on.
    On,
    /// Listed to Claude by its name only, which costs less.
    NameOnly,
    /// Not listed to Claude: only the person runs it, as a slash command. Claude Code's own
    /// `/skills` says "user-only"; it is set from a terminal.
    UserInvocableOnly,
    /// Neither listed nor run.
    Off,
}

/// A skill of the project, as the Skills tab lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    pub name: String,
    pub source: SkillSource,
    /// The plugin it comes with, for a plugin's skill, which goes with its plugin.
    pub plugin: Option<String>,
    /// What it costs in the listing, when Claude Code lists it.
    pub tokens: Option<u32>,
    pub state: SkillState,
    /// The settings file whose `skillOverrides` gives the state: none when none does.
    pub set_in: Option<SettingsScope>,
}

/// What Claude Code's listing of skills holds and costs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SkillListing {
    /// How many skills it lists.
    pub total: u32,
    /// How many fit it with their description: past its budget, the rest are listed without.
    pub included: u32,
    pub tokens: u32,
}

/// What the Skills tab shows for a project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Skills {
    /// By source, as Claude Code's own `/skills` groups them, and by name within one.
    pub skills: Vec<Skill>,
    /// None when Claude Code was not asked or did not say.
    pub listing: Option<SkillListing>,
    pub broken: Vec<BrokenSettingsFile>,
}

impl SkillState {
    /// Its value in `skillOverrides`.
    const fn setting(self) -> &'static str {
        match self {
            Self::On => "on",
            Self::NameOnly => "name-only",
            Self::UserInvocableOnly => "user-invocable-only",
            Self::Off => "off",
        }
    }

    /// The state a `skillOverrides` value names, when it is one Claude Code knows.
    fn named(value: &str) -> Option<Self> {
        [Self::On, Self::NameOnly, Self::UserInvocableOnly, Self::Off]
            .into_iter()
            .find(|state| state.setting() == value)
    }
}

/// Whether the skill `name` is a plugin's, named `plugin:skill`: it goes with its plugin, and
/// `skillOverrides` does not reach it.
fn of_a_plugin(name: &str) -> bool {
    name.contains(':')
}

/// The state `file`'s `skillOverrides` gives the skill `name`, when it gives one Claude Code
/// knows.
fn override_in(file: &ReadSettingsFile, name: &str) -> Option<SkillState> {
    file.settings
        .get("skillOverrides")
        .and_then(|overrides| overrides.get(name))
        .and_then(Value::as_str)
        .and_then(SkillState::named)
}

/// The state Claude Code applies to the skill `name`, with the scope of its file, as it merges
/// the files. None when none sets it, and it is on.
fn applied(files: &[ReadSettingsFile], name: &str) -> Option<(SkillState, SettingsScope)> {
    applied_setting(files, |file| override_in(file, name)).map(|(file, state)| (state, file.scope))
}

/// The names `files` give a state in `skillOverrides`, each once, but a plugin's skill's, named
/// `plugin:skill`, which goes with its plugin.
fn overridden(files: &[ReadSettingsFile]) -> Vec<&str> {
    let mut names: Vec<&str> = Vec::new();
    let all = files
        .iter()
        .filter_map(|file| file.settings.get("skillOverrides")?.as_object())
        .flat_map(|overrides| overrides.keys());
    for name in all {
        if !of_a_plugin(name) && !names.contains(&name.as_str()) {
            names.push(name);
        }
    }
    names
}

/// The order the sources are listed in.
fn rank(source: SkillSource) -> u8 {
    match source {
        SkillSource::Personal => 0,
        SkillSource::Project => 1,
        SkillSource::Plugin => 2,
        SkillSource::BuiltIn => 3,
        SkillSource::Other => 4,
    }
}

impl ClaudeConfiguration {
    /// Where the skill `name`, which Claude Code did not list, comes from: the person's own when
    /// their skills folder has it, the project's when its `.claude/skills` has it, else Claude
    /// Code's own.
    fn source_of(&self, project: Option<&Path>, name: &str) -> SkillSource {
        let has = |folder: &Path| folder.join("skills").join(name).join("SKILL.md").is_file();
        if has(&self.folder) {
            SkillSource::Personal
        } else if project.is_some_and(|project| has(&project.join(".claude"))) {
            SkillSource::Project
        } else {
            SkillSource::BuiltIn
        }
    }

    /// The skills of `project`, or with none of the Playground (ADR 0079): those Claude Code
    /// `listed`, each with its source and tokens, and the state the user, project, local and
    /// managed settings files give it, and those the files turn off or make only the person's,
    /// which Claude Code does not list. A plugin's skill goes with its plugin, and is on. A
    /// settings file that does not parse is listed as broken. Without a listing, no skill is.
    #[must_use]
    pub fn skills(&self, project: Option<&Path>, listed: Option<&LoadedSkills>) -> Skills {
        let (files, broken) = self.read_settings_files(project);
        let mut skills: Vec<Skill> = listed
            .map(|listed| listed.skills.as_slice())
            .unwrap_or_default()
            .iter()
            .map(|skill| {
                let applied = (skill.source != SkillSource::Plugin)
                    .then(|| applied(&files, &skill.name))
                    .flatten();
                Skill {
                    name: skill.name.clone(),
                    source: skill.source,
                    plugin: skill.plugin.clone(),
                    tokens: Some(skill.tokens),
                    state: applied.map_or(SkillState::On, |(state, _)| state),
                    set_in: applied.map(|(_, scope)| scope),
                }
            })
            .collect();
        // Claude Code leaves a skill that is off or only the person's out of its listing; it is
        // listed here so that it can be turned on again.
        if listed.is_some() {
            for name in overridden(&files) {
                if skills.iter().any(|skill| skill.name == name) {
                    continue;
                }
                if let Some((state @ (SkillState::Off | SkillState::UserInvocableOnly), scope)) =
                    applied(&files, name)
                {
                    skills.push(Skill {
                        name: name.to_owned(),
                        source: self.source_of(project, name),
                        plugin: None,
                        tokens: None,
                        state,
                        set_in: Some(scope),
                    });
                }
            }
        }
        skills.sort_by(|a, b| (rank(a.source), &a.name).cmp(&(rank(b.source), &b.name)));
        Skills {
            skills,
            listing: listed.map(|listed| SkillListing {
                total: listed.total,
                included: listed.included,
                tokens: listed.tokens,
            }),
            broken,
        }
    }

    /// Sets the skill `name` to `state` in `skillOverrides` (ADR 0079): in the local settings
    /// file of `project`, as Claude Code's own `/skills` saves it, or with none, for the
    /// Playground, in the person's own file. Only that skill's value changes; the value is written
    /// even when it is on, so that it stands over another file's.
    ///
    /// # Errors
    ///
    /// A file that does not parse, or whose `skillOverrides` is not a JSON object, is not written:
    /// `Broken`. A plugin's skill, named `plugin:skill`, which goes with its plugin, and a file
    /// that could not be written: `NotWritten`.
    pub fn set_skill_state(
        &self,
        project: Option<&Path>,
        name: &str,
        state: SkillState,
    ) -> Result<(), SettingsWriteError> {
        if of_a_plugin(name) {
            return Err(SettingsWriteError::NotWritten(
                "a plugin's skill goes with its plugin".to_owned(),
            ));
        }
        let scope = if project.is_some() {
            SettingsScope::Local
        } else {
            SettingsScope::User
        };
        let file = self.settings_file_for(project, scope).ok_or_else(|| {
            SettingsWriteError::NotWritten("there is no settings file to write".to_owned())
        })?;
        file.change(|settings| {
            let Value::Object(overrides) = settings
                .entry("skillOverrides")
                .or_insert_with(|| Value::Object(Map::new()))
            else {
                return Err("its skillOverrides is not a JSON object".to_owned());
            };
            let value = Value::from(state.setting());
            if overrides.get(name) == Some(&value) {
                return Ok(false);
            }
            overrides.insert(name.to_owned(), value);
            Ok(true)
        })?;
        Ok(())
    }
}
