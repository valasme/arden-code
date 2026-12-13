//! Claude's context window (ADR 0044): Claude Code's answer to `get_context_usage`, asked with the
//! summary detail, which it answers from its own figures. A field that is missing or of another
//! shape gives no figure, so a change can only take the figure away, never stop a reply.
//!
//! The same answer names each memory file and skill Claude Code loaded, which the Claude Code page
//! shows (ADR 0079). They are read when the page asks, and kept nowhere.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;

use crate::context_window::{ContextPart, ContextPartKind, ContextWindow};

/// Whose a memory file is, as Claude Code says (ADR 0079).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MemoryKind {
    /// The person's own, for every project: `CLAUDE.md` in Claude Code's configuration folder.
    User,
    /// The project's, shared with everyone in it: its `CLAUDE.md`, `.claude/CLAUDE.md`, a file in
    /// `.claude/rules/`, or a `CLAUDE.md` in a folder above it.
    Project,
    /// The person's own in the project: `CLAUDE.local.md`.
    Local,
    /// The notes Claude keeps itself for the project, its `MEMORY.md`.
    AutoMemory,
    /// The organization's, which the person cannot change.
    Managed,
    /// A kind Claude Code added after this version of Arden Code.
    Other,
}

/// Where a skill comes from, as Claude Code says (ADR 0079).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SkillSource {
    /// The person's own, in Claude Code's configuration folder.
    Personal,
    /// The project's, in its `.claude/skills/`.
    Project,
    /// A plugin's.
    Plugin,
    /// Claude Code's own.
    BuiltIn,
    /// A source Claude Code added after this version of Arden Code.
    Other,
}

/// A memory file Claude Code loaded, by its own path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadedMemoryFile {
    pub path: String,
    pub kind: MemoryKind,
    pub tokens: u32,
}

/// A skill Claude Code lists to Claude.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadedSkill {
    pub name: String,
    pub source: SkillSource,
    /// The plugin it comes with, for a plugin's skill.
    pub plugin: Option<String>,
    /// Its `SKILL.md`, but for Claude Code's own.
    pub path: Option<String>,
    pub tokens: u32,
}

/// The skills Claude Code lists to Claude, and what the listing costs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadedSkills {
    /// How many skills there are.
    pub total: u32,
    /// How many fit the listing whole: past its budget, descriptions are cut.
    pub included: u32,
    /// What the listing costs.
    pub tokens: u32,
    pub skills: Vec<LoadedSkill>,
}

/// What Claude Code loaded, as it answers `get_context_usage` (ADR 0079).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Loaded {
    /// The memory files, in Claude Code's order. None when its answer has no list of them: not
    /// said is not counted, even as none.
    pub memory_files: Option<Vec<LoadedMemoryFile>>,
    /// The skills, when it said them.
    pub skills: Option<LoadedSkills>,
}

/// The start of the id of every `get_context_usage` the driver sends, so that its answer is known.
pub const CONTEXT_REQUEST: &str = "arden-context-";

/// A count of tokens, when it is one.
fn count(value: &Value) -> Option<u32> {
    value.as_u64().and_then(|tokens| u32::try_from(tokens).ok())
}

fn part(reported: &Value) -> Option<ContextPart> {
    Some(ContextPart {
        name: reported["name"].as_str()?.to_owned(),
        tokens: count(&reported["tokens"])?,
        kind: match reported["kind"].as_str() {
            Some("used") => ContextPartKind::Used,
            Some("deferred") => ContextPartKind::Deferred,
            Some("buffer") => ContextPartKind::Buffer,
            Some("free") => ContextPartKind::Free,
            _ => ContextPartKind::Other,
        },
    })
}

/// The context window in Claude Code's answer to `get_context_usage`, or none for an error or an
/// answer without its figures.
#[must_use]
pub fn window_in(error: Option<&str>, answer: &Value) -> Option<ContextWindow> {
    if error.is_some() {
        return None;
    }
    let size = count(&answer["maxTokens"]).filter(|size| *size > 0)?;
    Some(ContextWindow {
        used: count(&answer["totalTokens"])?,
        size,
        percent: count(&answer["percentage"])?,
        compacts_at: if answer["isAutoCompactEnabled"] == false {
            None
        } else {
            count(&answer["autoCompactThreshold"])
        },
        parts: answer["categories"]
            .as_array()
            .map(|parts| parts.iter().filter_map(part).collect())
            .unwrap_or_default(),
    })
}

fn memory_file(reported: &Value) -> Option<LoadedMemoryFile> {
    Some(LoadedMemoryFile {
        path: reported["path"].as_str()?.to_owned(),
        kind: match reported["type"].as_str()? {
            "User" => MemoryKind::User,
            "Project" => MemoryKind::Project,
            "Local" => MemoryKind::Local,
            "AutoMem" => MemoryKind::AutoMemory,
            "Managed" => MemoryKind::Managed,
            _ => MemoryKind::Other,
        },
        tokens: count(&reported["tokens"])?,
    })
}

fn skill(reported: &Value) -> Option<LoadedSkill> {
    Some(LoadedSkill {
        name: reported["name"].as_str()?.to_owned(),
        source: match reported["source"].as_str()? {
            "userSettings" => SkillSource::Personal,
            "projectSettings" => SkillSource::Project,
            "plugin" => SkillSource::Plugin,
            "built-in" => SkillSource::BuiltIn,
            _ => SkillSource::Other,
        },
        plugin: reported["pluginName"].as_str().map(str::to_owned),
        path: reported["path"].as_str().map(str::to_owned),
        tokens: count(&reported["tokens"])?,
    })
}

fn skills(reported: &Value) -> Option<LoadedSkills> {
    Some(LoadedSkills {
        total: count(&reported["totalSkills"])?,
        included: count(&reported["includedSkills"])?,
        tokens: count(&reported["tokens"])?,
        skills: reported["skillFrontmatter"]
            .as_array()
            .map(|skills| skills.iter().filter_map(skill).collect())
            .unwrap_or_default(),
    })
}

/// The memory files and skills in Claude Code's answer to `get_context_usage`, or nothing for an
/// error (ADR 0079). An entry that cannot be read is left out; an answer without them has none.
#[must_use]
pub fn loaded_in(error: Option<&str>, answer: &Value) -> Option<Loaded> {
    if error.is_some() {
        return None;
    }
    Some(Loaded {
        memory_files: answer["memoryFiles"]
            .as_array()
            .map(|files| files.iter().filter_map(memory_file).collect()),
        skills: skills(&answer["skills"]),
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    /// The real Claude Code 2.1.292's answer to `get_context_usage` with the summary detail, in a
    /// new conversation with nothing sent to the model.
    const ANSWER: &str = include_str!("fixtures/get-context-usage-2.1.292.json");

    fn recorded() -> Value {
        let frame: Value = serde_json::from_str(ANSWER).expect("the fixture is JSON");
        frame["response"]["response"].clone()
    }

    #[test]
    fn reads_the_window_claude_code_reports() {
        let window = window_in(None, &recorded()).expect("a context window");

        assert_eq!(window.used, 17_117);
        assert_eq!(window.size, 1_000_000);
        assert_eq!(window.percent, 2);
        assert_eq!(window.compacts_at, Some(967_000));
        let parts: Vec<_> = window
            .parts
            .iter()
            .map(|part| (part.name.as_str(), part.tokens, part.kind))
            .collect();
        assert_eq!(
            parts,
            [
                ("System prompt", 1911, ContextPartKind::Used),
                ("System tools", 13_203, ContextPartKind::Used),
                ("System tools (deferred)", 20_353, ContextPartKind::Deferred),
                ("Skills", 2003, ContextPartKind::Used),
                ("Autocompact buffer", 33_000, ContextPartKind::Buffer),
                ("Free space", 949_883, ContextPartKind::Free),
            ]
        );
    }

    /// The real Claude Code 2.1.334's answer, in a project with every kind of memory file but the
    /// managed one, and a personal, a project, a plugin's and built-in skills (ADR 0079).
    const LOADED: &str = include_str!("fixtures/get-context-usage-2.1.334.json");

    fn recorded_loads() -> Value {
        let frame: Value = serde_json::from_str(LOADED).expect("the fixture is JSON");
        frame["response"]["response"].clone()
    }

    #[test]
    fn reads_the_memory_files_claude_code_loaded_with_their_kind_and_tokens() {
        let loaded = loaded_in(None, &recorded_loads()).expect("what Claude Code loaded");

        let files: Vec<_> = loaded
            .memory_files
            .as_deref()
            .expect("the memory files")
            .iter()
            .map(|file| (file.path.as_str(), file.kind, file.tokens))
            .collect();
        assert_eq!(
            files,
            [
                (
                    r"C:\Users\Public\arden-probe\config\CLAUDE.md",
                    MemoryKind::User,
                    10
                ),
                (
                    r"C:\Users\Public\arden-probe\project\CLAUDE.md",
                    MemoryKind::Project,
                    12
                ),
                (
                    r"C:\Users\Public\arden-probe\project\.claude\rules\testing.md",
                    MemoryKind::Project,
                    15
                ),
                (
                    r"C:\Users\Public\arden-probe\project\CLAUDE.local.md",
                    MemoryKind::Local,
                    19
                ),
                (
                    r"C:\Users\Public\arden-probe\config\projects\C--Users-Public-arden-probe-project\memory\MEMORY.md",
                    MemoryKind::AutoMemory,
                    19
                ),
            ]
        );
    }

    #[test]
    fn reads_the_skills_claude_code_listed_with_their_source_plugin_path_and_tokens() {
        let skills = loaded_in(None, &recorded_loads())
            .and_then(|loaded| loaded.skills)
            .expect("the skills");

        assert_eq!(
            (skills.total, skills.included, skills.tokens),
            (15, 15, 1950)
        );
        assert_eq!(skills.skills.len(), 15);
        assert_eq!(
            skills.skills[..4],
            [
                LoadedSkill {
                    name: "tidy-notes".into(),
                    source: SkillSource::Personal,
                    plugin: None,
                    path: Some(
                        r"C:\Users\Public\arden-probe\config\skills\tidy-notes\SKILL.md".into()
                    ),
                    tokens: 19,
                },
                LoadedSkill {
                    name: "release-check".into(),
                    source: SkillSource::Project,
                    plugin: None,
                    path: Some(
                        r"C:\Users\Public\arden-probe\project\.claude\skills\release-check\SKILL.md"
                            .into()
                    ),
                    tokens: 23,
                },
                LoadedSkill {
                    name: "greet:hello".into(),
                    source: SkillSource::Plugin,
                    plugin: Some("greet".into()),
                    path: Some(
                        r"C:\Users\Public\arden-probe\market\plugins\greet\skills\hello\SKILL.md"
                            .into()
                    ),
                    tokens: 16,
                },
                LoadedSkill {
                    name: "dataviz".into(),
                    source: SkillSource::BuiltIn,
                    plugin: None,
                    path: None,
                    tokens: 482,
                },
            ]
        );
    }

    #[test]
    fn keeps_a_kind_or_source_it_does_not_know_and_skips_an_entry_it_cannot_read() {
        let answer = json!({
            "memoryFiles": [
                { "path": "C:\\Policy\\CLAUDE.md", "type": "Managed", "tokens": 4 },
                { "path": "C:\\Later\\CLAUDE.md", "type": "Imported", "tokens": 5 },
                { "path": "C:\\Broken\\CLAUDE.md", "type": "User", "tokens": "five" },
                { "type": "User", "tokens": 5 }
            ],
            "skills": {
                "totalSkills": 2,
                "includedSkills": 1,
                "tokens": 9,
                "skillFrontmatter": [
                    { "name": "later", "source": "remoteSettings", "tokens": 9 },
                    { "name": "broken", "source": "userSettings" }
                ]
            }
        });

        let loaded = loaded_in(None, &answer).expect("what Claude Code loaded");

        let kinds: Vec<_> = loaded
            .memory_files
            .iter()
            .flatten()
            .map(|file| file.kind)
            .collect();
        assert_eq!(kinds, [MemoryKind::Managed, MemoryKind::Other]);
        let skills = loaded.skills.expect("the skills");
        assert_eq!((skills.total, skills.included, skills.tokens), (2, 1, 9));
        assert_eq!(
            skills.skills,
            [LoadedSkill {
                name: "later".into(),
                source: SkillSource::Other,
                plugin: None,
                path: None,
                tokens: 9,
            }]
        );
    }

    #[test]
    fn an_error_gives_nothing_and_an_answer_without_them_gives_no_files_or_skills() {
        assert_eq!(loaded_in(Some("Unknown subtype"), &recorded_loads()), None);

        let without = loaded_in(None, &json!({ "totalTokens": 10 })).expect("an answer");
        assert_eq!(without.memory_files, None, "not said is not none counted");
        assert_eq!(without.skills, None);

        let empty = loaded_in(None, &json!({ "memoryFiles": [] })).expect("an answer");
        assert_eq!(empty.memory_files, Some(Vec::new()));
    }

    #[test]
    fn an_error_gives_no_window() {
        assert_eq!(window_in(Some("Unknown subtype"), &recorded()), None);
    }

    #[test]
    fn an_answer_without_its_figures_gives_no_window() {
        assert_eq!(window_in(None, &json!({})), None);
        assert_eq!(
            window_in(
                None,
                &json!({ "totalTokens": 10, "maxTokens": 0, "percentage": 0 })
            ),
            None
        );
        assert_eq!(
            window_in(
                None,
                &json!({ "totalTokens": "many", "maxTokens": 200_000, "percentage": 1 })
            ),
            None
        );
    }

    #[test]
    fn a_claude_code_that_does_not_compact_has_no_compaction_point() {
        let mut answer = recorded();
        answer["isAutoCompactEnabled"] = json!(false);

        assert_eq!(
            window_in(None, &answer).map(|window| window.compacts_at),
            Some(None)
        );
    }

    #[test]
    fn keeps_a_part_of_a_kind_it_does_not_know_and_skips_one_it_cannot_read() {
        let answer = json!({
            "totalTokens": 50,
            "maxTokens": 200_000,
            "percentage": 0,
            "categories": [
                { "name": "Plugins", "tokens": 50, "kind": "plugins" },
                { "name": "Broken", "tokens": "fifty", "kind": "used" }
            ]
        });

        let window = window_in(None, &answer).expect("a context window");

        assert_eq!(
            window.parts,
            [ContextPart {
                name: "Plugins".into(),
                tokens: 50,
                kind: ContextPartKind::Other,
            }]
        );
        assert_eq!(window.compacts_at, None);
    }
}
