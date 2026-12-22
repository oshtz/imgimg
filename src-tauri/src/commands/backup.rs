use std::path::PathBuf;
use std::sync::Mutex;

use tauri::{AppHandle, State};

use crate::error::AppResult;
use crate::services::library_backup::{self, BackupSummary, RestoreOutcome};
use crate::state::AppState;

/// What happened to a restore at startup, until the UI has shown it.
pub struct RestoreNotice(Mutex<Option<RestoreOutcome>>);

impl RestoreNotice {
    pub fn new(outcome: Option<RestoreOutcome>) -> Self {
        Self(Mutex::new(outcome))
    }
}

#[tauri::command]
pub async fn create_library_backup(
    state: State<'_, AppState>,
    destination: String,
) -> AppResult<BackupSummary> {
    library_backup::create_backup(
        &state.db,
        &state.data_dir,
        &state.storage_dir,
        PathBuf::from(destination),
    )
    .await
}

/// Check and unpack a backup, then restart; the swap happens at startup.
#[tauri::command]
pub async fn restore_library_backup(
    app: AppHandle,
    state: State<'_, AppState>,
    source: String,
) -> AppResult<()> {
    library_backup::prepare_restore(&state.db, &state.data_dir, PathBuf::from(source)).await?;
    app.request_restart();
    Ok(())
}

#[tauri::command]
pub fn take_restore_notice(notice: State<'_, RestoreNotice>) -> Option<RestoreOutcome> {
    notice.0.lock().ok()?.take()
}
