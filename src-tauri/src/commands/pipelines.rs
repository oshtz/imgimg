use tauri::State;

use crate::commands::generations::create_generation;
use crate::db::models::Generation;
use crate::error::AppResult;
use crate::state::AppState;
use crate::stores::pipelines::{self, Pipeline, SourceStep};

#[tauri::command]
pub async fn save_pipeline(
    state: State<'_, AppState>,
    name: String,
    steps: Vec<SourceStep>,
) -> AppResult<Pipeline> {
    pipelines::save(&state.db, &state.storage, name, steps).await
}

#[tauri::command]
pub async fn list_pipelines(state: State<'_, AppState>) -> AppResult<Vec<Pipeline>> {
    pipelines::list(&state.db).await
}

#[tauri::command]
pub async fn delete_pipeline(state: State<'_, AppState>, id: String) -> AppResult<()> {
    pipelines::delete(&state.db, &id).await
}

#[tauri::command]
pub async fn run_pipeline_step(
    state: State<'_, AppState>,
    id: String,
    index: usize,
    prompt: String,
    image: Option<String>,
    parent_generation_id: Option<String>,
) -> AppResult<Generation> {
    let input = pipelines::step_input(
        &state.db,
        &state.storage,
        &id,
        index,
        prompt,
        image,
        parent_generation_id,
    )
    .await?;
    create_generation(state, input).await
}
