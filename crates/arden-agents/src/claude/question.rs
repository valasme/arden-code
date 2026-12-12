//! Claude's questions (ADR 0039): Claude Code's `AskUserQuestion` tool, asked through
//! `can_use_tool` like an approval request, and answered by handing the tool its input back with
//! the person's answers, keyed by each question's text.

use std::collections::HashSet;

use serde_json::{Map, Value};

use super::protocol::Permission;
use crate::model::{Item, Question, QuestionAnswer, QuestionOption, QuestionState};

/// The tool Claude asks its questions with.
pub const TOOL: &str = "AskUserQuestion";

/// A field's text, trimmed, when it has some.
fn text(value: &Value) -> Option<String> {
    value
        .as_str()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
}

/// A question's text exactly as Claude asked it, when it has some: Claude Code looks the answer up
/// by it, so it is kept as it is, not trimmed (#292).
fn key(value: &Value) -> Option<String> {
    value
        .as_str()
        .filter(|text| !text.trim().is_empty())
        .map(str::to_owned)
}

/// A question's options, each label once: the answer is the label, so two options with one label
/// are one choice, the first (#292).
fn options(asked: &Value) -> Vec<QuestionOption> {
    let mut labels = HashSet::new();
    asked["options"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|option| {
            Some(QuestionOption {
                label: text(&option["label"])?,
                description: text(&option["description"]),
            })
        })
        .filter(|option| labels.insert(option.label.clone()))
        .collect()
}

/// The questions in the tool's input. One without text is left out. Nothing, when two share a text:
/// Claude Code keys the answers by it, so they could not be told apart (#292).
fn questions(input: &Value) -> Vec<Question> {
    let Some(asked) = input["questions"].as_array() else {
        return Vec::new();
    };
    let questions: Vec<Question> = asked
        .iter()
        .filter_map(|asked| {
            Some(Question {
                header: text(&asked["header"]).unwrap_or_default(),
                question: key(&asked["question"])?,
                options: options(asked),
                multi_select: asked["multiSelect"].as_bool().unwrap_or(false),
            })
        })
        .collect();
    let mut texts = HashSet::new();
    if questions
        .iter()
        .all(|question| texts.insert(question.question.as_str()))
    {
        questions
    } else {
        Vec::new()
    }
}

/// The questions Claude Code asks, waiting for the person, or nothing when none can be read.
pub fn item(turn_id: &str, request_id: &str, permission: &Permission) -> Option<Item> {
    let questions = questions(&permission.input);
    if questions.is_empty() {
        return None;
    }
    Some(Item::Questions {
        id: format!("{turn_id}-questions-{request_id}"),
        tool_call_id: permission
            .tool_use_id
            .as_ref()
            .map(|id| format!("{turn_id}-{id}")),
        questions,
        answers: Vec::new(),
        state: QuestionState::Waiting,
    })
}

/// The answers to questions that were asked, in the order they were asked; others are dropped.
pub fn to_asked(item: &Item, answers: &[QuestionAnswer]) -> Vec<QuestionAnswer> {
    let Item::Questions { questions, .. } = item else {
        return Vec::new();
    };
    questions
        .iter()
        .filter_map(|asked| {
            answers
                .iter()
                .find(|answer| answer.question == asked.question)
                .cloned()
        })
        .collect()
}

/// The tool's input with the person's answers, as Claude Code reads them.
pub fn answered_input(input: &Value, answers: &[QuestionAnswer]) -> Value {
    let by_question: Map<String, Value> = answers
        .iter()
        .map(|answer| {
            (
                answer.question.clone(),
                Value::String(answer.answer.clone()),
            )
        })
        .collect();
    let mut updated = input.clone();
    if let Value::Object(fields) = &mut updated {
        fields.insert("answers".to_owned(), Value::Object(by_question));
    }
    updated
}

/// The same questions, answered or given up on.
pub fn with_answers(item: &Item, answers: Vec<QuestionAnswer>, state: QuestionState) -> Item {
    match item {
        Item::Questions {
            id,
            tool_call_id,
            questions,
            ..
        } => Item::Questions {
            id: id.clone(),
            tool_call_id: tool_call_id.clone(),
            questions: questions.clone(),
            answers,
            state,
        },
        other => other.clone(),
    }
}
