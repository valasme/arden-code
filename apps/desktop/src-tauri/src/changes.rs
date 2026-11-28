//! The command for Changes in the inspector (ADR 0070): a project's uncommitted changes, read
//! with the person's own `git`, only in a trusted project.

use std::path::PathBuf;
use std::sync::Arc;

use arden_agents::changes::{Changes, GitChanges};
use arden_core::error::{AppError, ErrorCode};
use tauri::State;

use crate::sessions::Sessions;

/// Reads projects' changes, when programs can be supervised on this computer.
pub struct ProjectChanges(pub Option<Arc<GitChanges>>);

/// The uncommitted changes in a project's folder, as Git sees them (ADR 0070). An untrusted
/// project is not read: a repository's own config can make Git run programs. Git runs on a
/// background thread.
///
/// # Errors
///
/// Returns an error when there is no such project, programs cannot be supervised, or Git failed.
#[tauri::command]
#[specta::specta]
pub async fn project_changes(
    project_id: String,
    sessions: State<'_, Sessions>,
    changes: State<'_, ProjectChanges>,
) -> Result<Changes, AppError> {
    let project = sessions
        .list()
        .projects
        .into_iter()
        .map(|listing| listing.project)
        .find(|project| project.id == project_id)
        .ok_or_else(|| AppError::new(ErrorCode::SessionNotFound))?;
    if !project.trusted {
        return Ok(Changes::Untrusted);
    }
    let reader = changes
        .0
        .clone()
        .ok_or_else(|| AppError::new(ErrorCode::ProcessSupervisor))?;
    let folder = PathBuf::from(project.path);
    tauri::async_runtime::spawn_blocking(move || reader.read(&folder))
        .await
        .map_err(|error| AppError::new(ErrorCode::Unexpected).with_details(error.to_string()))?
        .map_err(|error| {
            tracing::warn!(project = %project_id, %error, "changes could not be read");
            AppError::new(ErrorCode::ChangesUnreadable).with_details(error.to_string())
        })
}
