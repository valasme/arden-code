//! The command for Git and the host CLIs: finding out which are installed (#227).

use std::sync::{Arc, Mutex, PoisonError};

use arden_agents::git_clis::{self, GitCliDetection};
use arden_core::error::{AppError, ErrorCode};
use arden_process::supervisor::Supervisor;
use tauri::{AppHandle, Manager, State};

use crate::agents::Programs;

/// What was found about Git and the host CLIs, once they were looked for: kept, so that Settings →
/// Git need not look again when it opens.
#[derive(Default)]
pub struct GitCliDetections(Mutex<Option<Vec<GitCliDetection>>>);

impl GitCliDetections {
    fn kept(&self) -> Option<Vec<GitCliDetection>> {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn keep(&self, found: Vec<GitCliDetection>) {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner) = Some(found);
    }
}

/// Looks for Git and the host CLIs. Asking each for its version can take a moment, so it runs off
/// the thread of the window.
async fn look(supervisor: Arc<Supervisor>) -> Result<Vec<GitCliDetection>, AppError> {
    tauri::async_runtime::spawn_blocking(move || git_clis::detect_all(&supervisor))
        .await
        .map_err(|error| AppError::new(ErrorCode::Unexpected).with_details(error.to_string()))
}

/// Looks for Git and the host CLIs once, in the background after start, and keeps what was found.
pub fn detect_after_start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Some(supervisor) = app.state::<Programs>().0.clone() else {
            return;
        };
        match look(supervisor).await {
            Ok(found) => app.state::<GitCliDetections>().keep(found),
            Err(error) => tracing::warn!(
                code = error.code.as_str(),
                details = error.details.as_deref().unwrap_or_default(),
                "Git and the host CLIs could not be looked for"
            ),
        }
    });
}

/// What was found about Git, `gh` and `glab`: where they are, which version, and whether each host
/// CLI is signed in. It changes nothing. What was found is kept; `fresh` looks again, as Look again
/// does.
///
/// # Errors
///
/// Returns `ARD-PROC-001` when programs cannot be supervised on this computer, and an unexpected
/// error when the search itself could not run.
#[tauri::command]
#[specta::specta]
pub async fn detect_git_clis(
    fresh: bool,
    programs: State<'_, Programs>,
    detections: State<'_, GitCliDetections>,
) -> Result<Vec<GitCliDetection>, AppError> {
    if !fresh && let Some(kept) = detections.kept() {
        return Ok(kept);
    }
    let found = look(programs.supervisor()?).await?;
    detections.keep(found.clone());
    Ok(found)
}
