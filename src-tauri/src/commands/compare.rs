use serde::Serialize;
use tauri::State;

use crate::error::AppResult;
use crate::state::AppState;
use crate::stores::{generation_store, library_store, workflow_store};

// ── Compare Groups ──

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareGroupEntry {
    pub generation_id: String,
    pub workflow_id: String,
    pub workflow_label: String,
    pub provider: String,
    pub status: String,
    pub assets: Vec<crate::db::models::Asset>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareGroup {
    pub group_id: String,
    pub prompt: String,
    pub created_at: String,
    pub entries: Vec<CompareGroupEntry>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareGroupsResponse {
    pub groups: Vec<CompareGroup>,
}

#[tauri::command]
pub async fn get_compare_groups(state: State<'_, AppState>) -> AppResult<CompareGroupsResponse> {
    let all_generations = generation_store::list_all(&state.db).await?;
    let all_workflows = workflow_store::list(&state.db).await?;
    let workflow_map: std::collections::HashMap<&str, &crate::db::models::WorkflowRecord> =
        all_workflows.iter().map(|w| (w.id.as_str(), w)).collect();

    let mut groups: std::collections::HashMap<String, CompareGroup> =
        std::collections::HashMap::new();

    // Recent generations are newest first. Restore the submitted model order
    // inside each row, then sort the groups by recency below.
    for gen in all_generations.iter().rev() {
        let compare_group_id = gen
            .workflow_params
            .as_ref()
            .and_then(|wp| wp.get("compare_group_id"))
            .and_then(|v| v.as_str());

        let group_id = match compare_group_id {
            Some(id) => id.to_string(),
            None => continue,
        };

        let wf = workflow_map.get(gen.workflow_used.as_str());
        let engine = wf
            .map(|w| match w.engine.as_str() {
                "replicate" => "replicate",
                "openrouter" => "openrouter",
                "fal" => "fal",
                "kie" => "kie",
                _ => "comfyui",
            })
            .unwrap_or("comfyui");

        let model = library_store::model_key(gen);
        let entry = CompareGroupEntry {
            generation_id: gen.id.clone(),
            workflow_id: gen.workflow_used.clone(),
            workflow_label: if model == gen.workflow_used {
                wf.map(|w| w.label.clone()).unwrap_or(model)
            } else {
                model
            },
            provider: engine.to_string(),
            status: gen.status.clone(),
            assets: gen.assets.clone(),
        };

        groups
            .entry(group_id.clone())
            .or_insert_with(|| CompareGroup {
                group_id,
                prompt: gen.prompt.clone(),
                created_at: gen.created_at.clone(),
                entries: Vec::new(),
            })
            .entries
            .push(entry);
    }

    let mut sorted: Vec<CompareGroup> = groups.into_values().collect();
    sorted.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    sorted.truncate(50);

    Ok(CompareGroupsResponse { groups: sorted })
}
